---
category: Skills
---

# Child specs

A task may write another spec, and a later task may wait for every task
of a spec to land. An SDK rewrite needs both: its architecture spec has a
task that writes each component's spec, and its validation tasks wait for
every component to land. List form today refuses any `Depends on:`
bullet, and nothing makes the issues of a spec that a task wrote.

```markdown
- [x] `segment-design` Write the segment design spec
  - Writes spec: `specs/todo/rewrite/segment.md`
  - The spec has `## Requirements`, `## Design` and `## Tasks`.
- [x] `segment-check` Check the landed segment
  - Depends on spec: `segment`
  - `docs/validation/segment.md` records each check and its result.
```

## Requirements

- R1. A leaf SHALL be able to name, with a `Writes spec:` bullet, one
  spec file under `specs/todo/` that its PR adds.
- R2. A leaf SHALL be able to wait, with a `Depends on spec:` bullet, for
  every task of a named spec to land. Any other `Depends on:` bullet
  SHALL still be refused.
- R3. The graph JSON, the Mermaid diagram and the issue body SHALL show
  both bullets.
- R4. Each task issue of a spec SHALL be blocked by the last tasks of
  every spec it depends on, and a re-sync of either spec SHALL keep those
  links.
- R5. A work-loop session SHALL post the graph of a spec its PR writes,
  and SHALL make that spec's issues before it closes the writing task's
  issue.
- R6. A spec PR a session opens SHALL merge without a person only when
  the spec it writes has no one-way door.
- R7. The design lens SHALL check both bullets, and SHALL check a writing
  task's acceptance on its PR.
- R8. The README SHALL describe child specs.

## Design

### The bullets

``- Writes spec: `PATH` `` names one file under `specs/todo/`. The leaf's
PR adds that file as a list form spec. The file's name without `.md` is
the child spec's name, which no other spec under `specs/` may already
use.

``- Depends on spec: `NAME` `` names a spec under `specs/`, or the child of
a leaf in the same spec. A leaf may have several. The named child's
writing leaf must come before the waiting leaf in the order: the waiting
leaf depends on it, directly or through other leaves. Both bullets are
not acceptance lines.

The spec-to-issues skill refuses:

- a `Writes spec:` path outside `specs/todo/`, or one another leaf or
  spec already uses,
- a `Depends on spec:` name that is no spec and no leaf's child,
- a waiting leaf that doesn't depend on its child's writing leaf,
- a spec that depends on itself, directly or through the specs it names,
  and
- a `PRs: one` line in a spec that has a `Writes spec:` leaf.

A spec with a `Writes spec:` leaf always has `"prs": "split"`, whatever
`SPEC_PR` says. One PR would build a waiting leaf before its child spec
had issues, since blockers inside a one-PR spec don't hold its claim.

### Graph and issues

A leaf entry gets `"writes_spec": "PATH"` and
`"depends_on_specs": ["NAME"]`, in that order, right after `depends_on`
and before `door`. The Mermaid diagram draws each written or named spec
as one node, `spec_NAME[["spec NAME"]]`, with an arrow from the leaf that
writes it and an arrow to each leaf that waits on it.

The issue body gets a line per bullet under `Depends on:`, before
`Door:`, and one marker per bullet after the `order:`, `old-pr` and
`group` markers and before `spec-pr:one`:

```markdown
Writes spec: `specs/todo/rewrite/segment.md`
Depends on spec: `segment`

<!-- writes-spec: specs/todo/rewrite/segment.md -->
<!-- needs-spec: segment -->
```

A spec's last tasks are its issues that no other issue of the spec
depends on. When an issue with `needs-spec: NAME` exists, and spec
`NAME` has issues, the create step adds a blocked-by link from each of
`NAME`'s last tasks. It runs for both orders of creation:

- Creating a spec's issues links each new issue that has a `needs-spec`
  marker to the last tasks of each spec it names that has issues.
- Creating a spec's issues links each open issue whose `needs-spec`
  marker names this spec to this spec's new last tasks. It finds them
  in one read of the open issues with `LABEL`, by their bodies.

A spec whose issues all closed adds no link: the waiting issue is
already free. A re-sync of either spec adds each missing link and
deletes each link to an issue that is no longer a last task. A re-sync
of the waiting spec rewrites an open issue's body when its
`writes_spec` or `depends_on_specs` changed, and deletes its links to a
spec it no longer names. These spec links are not in the graph JSON.
The create step's check expects each issue's blockers to be its
`depends_on` issues plus its spec links, and a re-sync deletes a spec
link only for the reasons above, never as one the new graph lacks.

A spec node's Mermaid name follows the leaf rule on `spec_NAME`, and
the refusal of two equal node names covers spec nodes too.

### The work loop

The waiting leaf depends on the writing leaf, so it stays blocked until
the writing task's issue closes. The work loop closes that issue only
after the child's issues exist, so the waiting issue can never become
ready in between.

- **No close on merge.** No PR body has a `Closes #N` line for an issue
  with a `writes-spec` marker, whether the PR holds it alone or as a set
  member, and the `Minimal` workflow's close job skips an
  issue whose body has a `writes-spec` marker, in
  `.github/workflows/minimal.yml` and in the copy under
  `skill/repo-setup/`. The work loop's Merged step leaves that issue
  open for Tidy.
- **No stack.** No task stacks on the PR of an issue with a
  `writes-spec` marker, so the waiting leaf can't start on the writing
  task's open PR.
- **Build.** A task with a `writes-spec` marker writes that file. Before
  it requests the lenses, the session posts the graph and the
  `spec/graph` status on its PR, by the spec-to-issues skill.
- **Merge.** When the child spec has no one-way door, the session turns
  on auto-merge as for any task. When it has one, the session doesn't:
  it adds `needs-human` to the PR, and a person merges it. That is the
  approval [rules.md](../../../skill/rules.md#one-way-doors) asks for.
- **Tidy.** Before it closes an issue whose PR merged, a session runs the
  spec-to-issues create step for that issue's `writes-spec` path. It
  closes the issue once the create step's check passes. When the create
  step stops on a difference, the issue stays open with `needs-human`.

### The design lens

On a spec PR, the lens also checks the rules under
[The bullets](#the-bullets). Its graph check compares `writes_spec` and
`depends_on_specs` too, and expects the spec nodes and their arrows in
the Mermaid diagram. On a task PR whose issue has a
`writes-spec` marker, it also checks each acceptance line of that issue,
as the code lens does for a code task.

## Tasks

- [x] `child-format` Read both bullets in spec-to-issues (R1) (R2) (R3) (R4)
  - Door: one-way: adds the `Writes spec:` and `Depends on spec:` bullets, the `writes_spec` and `depends_on_specs` JSON keys and the `writes-spec` and `needs-spec` issue markers, which specs and sessions use.
  - `skill/spec-to-issues/SKILL.md` reads both bullets and refuses the five cases in the design's bullet rules, and still refuses every other `Depends on:` bullet.
  - Its one PR or split rules give a spec with a `Writes spec:` leaf `"prs": "split"`.
  - Its graph JSON key order lists `writes_spec` and `depends_on_specs` right after `depends_on`, and its Mermaid rules draw each written or named spec as one node with the design's arrows.
  - Its create step writes the body lines and markers where the design puts them, and links last tasks for both orders of creation, as the design says.
  - Its create step's check expects each issue's spec links as well as its `depends_on` blockers.
  - Its re-sync adds each missing spec link, rewrites a body whose `writes_spec` or `depends_on_specs` changed, deletes each spec link to an issue that is no longer a last task or to a spec the issue no longer names, and deletes no other spec link.
  - `skill/spec-to-issues/examples/list.md` has a leaf with each bullet.
- [x] `child-uses` Use child specs in the loop, lens and docs (**PARALLEL**)
  - [x] `child-loop` Write, merge and project child specs in the loop (R5) (R6)
    - `skill/work-loop/SKILL.md` lists the `writes-spec` and `needs-spec` markers in its markers table.
    - Its claim and set body steps write no `Closes #N` line for an issue with a `writes-spec` marker, and its Merged step leaves that issue open for Tidy.
    - Its ready rule lets no task stack on the PR of an issue with a `writes-spec` marker.
    - The close job in `.github/workflows/minimal.yml` and in `skill/repo-setup/minimal.yml` skips an issue whose body has a `writes-spec` marker.
    - Its build step posts the graph and `spec/graph` status for a `writes-spec` task before it requests the lenses.
    - Its merge step adds `needs-human` instead of auto-merge when the child spec has a one-way door.
    - Its Tidy step runs the create step for a `writes-spec` path before it closes the issue, and leaves the issue open with `needs-human` when the create step stops.
  - [x] `child-lens` Check child spec bullets and writing tasks in the design lens (R7)
    - `skill/lens-review/briefs/design.md` fails each case in the design's bullet rules.
    - Its graph rules compare `writes_spec` and `depends_on_specs`, and expect each spec node and its arrows in the Mermaid diagram.
    - It checks each acceptance line of a task issue with a `writes-spec` marker on that task's PR.
    - `skill/lens-review/SKILL.md` step 2 reads that issue's acceptance for the design lens.
  - [x] `child-docs` Describe child specs in the README (R8)
    - `README.md`'s spec formats section describes both bullets with one example, and its markers table lists `writes-spec` and `needs-spec`.
