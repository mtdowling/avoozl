---
name: spec-to-prs
description: Lint a list form spec under `specs/`, and once the spec
  merges open the draft PR of its first phase. After a revision merges,
  bring the open phase PR up to date.
---

# Turn a spec into phase PRs

Lint the list form spec with `graph` even when the repository
[waives reviews](../rules.md#review-mode). After the merge, this skill
claims the spec's first phase and opens its draft PR. The PR body lists
the phase's tasks. The spec on `BASE` records what landed.

A spec lives at `specs/todo/<category>/<name>.md` while it has work, and
moves to `specs/done/<category>/<name>.md` in its last phase's PR. A
spec under `specs/done/` gets no phase PR.

```sh
sh skill/scripts/internal/graph specs/todo/skills/release-notes.md
```

Use the real values of these names in every command:

- `REPO`: the repository, such as `mtdowling/avoozl`.
- `SCRIPTS`: the [internal scripts](../rules.md#internal-scripts) folder.
- `BASE`: the branch specs merge into, such as `main`.
- `CHECKOUT`: a clone of `REPO`.
- `SESSION`: the work-loop session name of the caller, such as `loop-a`.
- `SPEC`: the spec's name, its file name without `.md`.
- `PATH`: the spec file, such as `specs/todo/skills/release-notes.md`.

## Read a list form spec

A list form spec is a Markdown file under `specs/` whose `## Tasks`
section is a list of checkbox items that each start with a backtick slug.
It may also have front matter and `## Requirements` and `## Design`
sections, and under `specs/todo/` it holds its
[task graph block](#the-task-graph-block). See the
[list form example](examples/list.md).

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

- An item belongs to the nearest item above it with a smaller indent. An
  item is a group when checkbox items sit under it, and a leaf
  otherwise. Each leaf is one task, and its slug is the ID. A slug never
  changes, and no slug is `all`.
- A leaf's title may cite requirements, such as `(R2)`. The review uses
  the citations for coverage.
- A leaf's plain bullets, at any depth under it, are its acceptance, one
  line each. A line indented deeper than the `- ` of the bullet above it
  continues that bullet.
- A `- Door: one-way: <why>` bullet marks the leaf one-way, as
  [One-way doors](../rules.md#one-way-doors) says. A
  ``- Writes spec: `PATH` `` or ``- Depends on spec: `NAME` `` bullet
  links the leaf to another spec, as [Child specs](#child-specs) says.
  None of these is an acceptance line.
- The tags `(**PARALLEL**)`, `(**MANUAL**)` and `(**PHASE**)` sit at the
  end of a title, each at most once. A `(**MANUAL**)` leaf is a task a
  person does, as the work loop's
  [Manual tasks](../work-loop/SKILL.md#manual-tasks-and-spec-links)
  says.
- A box is ` ` (open), or `x` or `X` (ticked). A ticked leaf, or a leaf
  under a ticked group, has landed, and leaves the graph: each leaf that
  depended on it depends on what it depended on instead.

Order comes from the list alone. Top-level items, and the children of a
group without `(**PARALLEL**)`, run in order: each waits on the one
before it. Every child of a `(**PARALLEL**)` group waits on what the
group waits on. In the snippet above, `union-generator` and
`union-fixtures` each wait on `union-design`, and `union-accept` waits
on both.

## Phases

A phase is the work one PR lands, or with `PR_SCOPE` `spec` the least
work one PR lands, since one PR may build several phases in a row, as
rules.md's [PR scope](../rules.md#pr-scope) says. A spec names its phases as top-level
items that end in `(**PHASE**)`, in the order they land:

```markdown
## Tasks

- [ ] `shapes` Port the shapes (**PHASE**)
  - [ ] `shapes-types` Generate the shape types
    - The generated types compile.
- [ ] `bench` Benchmark the client (**PHASE**)
  - The benchmark report is in `docs/bench.md`.
```

Every top-level item is a phase, or none is and the spec is one phase,
`all`. A phase item may be a group or a leaf. A phase is open while one
of its leaves is unticked, and the spec's next phase is its first open
one. Split a spec into phases where a reviewer should see one coherent
piece, such as one level of a rewrite. For size, split only a phase
whose expected hand-written non-test diff passes the
[split bar](../rules.md#fixed-values), and keep any phase under it
whole, as [Split a big phase](../rules.md#split-a-big-phase) says.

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
  leaf's phase PR adds. Once that phase merges, the child is a spec on
  `BASE` with its own phase PRs.
- ``- Depends on spec: `NAME` `` names a spec under `specs/`, or the
  child of a leaf in the same spec. The leaf waits until spec `NAME` is
  under `specs/done/` on `BASE`. A leaf that waits on a child sits in a
  later phase than the child's writer.

## The task graph block

A spec under `specs/todo/` holds a Mermaid diagram of every task, phase
and spec link, between the lines `<!-- task-graph -->` and
`<!-- /task-graph -->`, before `## Tasks`. It has no ticks, so a phase
PR that ticks tasks never changes it. After any change to the tasks,
write it again, which adds it when it is missing:

```sh
sh SCRIPTS/graph --write PATH
```

`graph` reads past the block when it reads the tasks, and refuses a
spec under `specs/todo/` whose block is missing or differs from what
`--write` would write.

### The spec PR body

The session that opens a spec PR, or pushes to one, draws the same
diagrams into the PR body, one per spec the PR changes under
`specs/todo/`, between the same two marker lines. Each push replaces
that section; nothing reads it back. `body` leaves the diagrams out with
a one-line note when they would pass GitHub's body limit:

```sh
gh pr view PR --repo REPO --json body --jq .body > /tmp/pr-PR.md
sh SCRIPTS/body --spec /tmp/pr-PR.md PATH... > /tmp/pr-PR-new.md
sh SCRIPTS/post REPO pr-edit PR /tmp/pr-PR-new.md
```

## Check the graph

`sh SCRIPTS/graph PATH [REF]`, from the top of a checkout, is the spec
linter. It parses the spec by the rules above and prints a Mermaid
diagram and the slim JSON of its phases and open tasks. On a refusal,
such as a leaf with no acceptance line, a dependency loop or a phase
shape the rules above don't allow, it prints one `PATH:LINE: problem`
line per problem and exits 1. `graph --checklist PHASE PATH [REF]`
prints one phase's checklist.

The JSON holds `spec`, `path`, `format` (`list`), `blobs`, `phases`
(each `id`, `title` and `open`, its count of unticked tasks) and
`tasks` (each open task's `id`, `title`, `phase`, `depends_on`, `door`,
`depends_on_specs` for a leaf with a `Depends on spec:` bullet, and
`group` for a leaf with a parent). Two worked examples set a task
list beside what `graph` prints: [a ticked task](examples/ticked.md)
and [a checkpoint](examples/child-spec.md) that waits on a child spec.

## Open the first phase PR after the merge

Once the spec PR merges into `BASE`, the session that merged it fetches
`BASE` in `CHECKOUT`, reads the first open phase from
`sh SCRIPTS/graph PATH origin/BASE` and claims it, as the work loop's
[Claim](../work-loop/SKILL.md#claim) says, when it has room for another
PR. It comments on the merged spec PR with the phase PR's URL, then
builds the phase. A session with no room claims nothing: the next
`ready` prints the phase's `open` line. When no open task of the phase
can start before a spec it depends on lands, claim nothing: `ready`
prints the phase's `waiting` line until that spec is under
`specs/done/`.

## After a revision

A revision goes through a new spec PR, or a `spec-SPEC` small PR. After it
merges, the open phase PR's holder finds it, as the work loop's
[Drive a PR](../work-loop/SKILL.md#drive-a-pr) says, and:

1. Merges `origin/BASE` into the phase branch and writes the body
   again, as the work loop's [Claim](../work-loop/SKILL.md#claim) says.
2. When the revision removed the open phase or ticked all its tasks,
   closes the PR with a comment that names the revision. The next
   turn's `ready` names the next phase.
