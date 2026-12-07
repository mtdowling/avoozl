# Task format

A spec describes an outcome and the evidence the team will accept for each
step. With `specsPath` set to `specs`, save this example as
`specs/todo/sdk/mapping.md`.

```markdown
---
repo: sdk
category: SDK
---

# Union mapping

An older SDK can read a response containing a new union variant.

## Tasks

- [ ] `union-design` Define how the SDK represents an unknown variant
  - The design gives the generated type and an example decoded value.
- [ ] `union-build` Implement the design and fixtures (**PARALLEL**)
  - [ ] `union-generator` Generate the union type
    - The generated decoder preserves an unknown variant's name and value.
  - [ ] `union-fixtures` Add compatibility fixtures
    - The fixtures contain one known variant and one unknown variant.
- [ ] `union-accept` Test the generated decoder against both fixtures
  - The compatibility test passes for both variants.
- [ ] `union-release` Authorize release (**MANUAL**)
  - The release owner records sign-off after reviewing the test result.
```

`avoozl validate mapping --json` reads the checkout. `tasks[].requires`
gives the prerequisites of each leaf. `checked` is true for a box marked
`[x]` or `[X]`.
`diagnostics` gives the file, line and reason for an invalid spec (exit 1).

The files alone tell a reader which open leaves have all their prerequisites
checked, including steps a person can take. To decide whether a worker can
claim a task, `advance` also needs the merged spec and verified evidence for
each prerequisite. A checkbox edit records progress. Unticking a landed
task's box reopens it, and so does an approved revision that changes the
task's own text. The GitHub workflow defines what proves a
landing or a human sign-off.

## Files

- Give each spec a name of 1 to 80 lowercase letters, digits and hyphens,
  starting with a letter or digit. Use it as the CLI argument.
- Use `<name>.md` with a `## Tasks` section, or a `<name>/` folder. A
  folder SHALL have one task list, either `tasks.md` or a Markdown file
  with `## Tasks`.
- Give each spec a `category` in its front matter. Avoozl refuses a spec
  without one and reports `spec.category-missing`.
- Put each spec two folders below the specs folder, at
  `<state>/<category>/<name>.md` or `<state>/<category>/<name>/`. The
  state is `done` when every box in the spec is ticked, and `todo`
  otherwise. The category folder is the `category` in lower case, with
  each run of other characters replaced by `-` and no `-` at either end.
  `category: Release Notes` goes in `release-notes/`.
- Write a new spec under `todo/<category>/`. A spec keeps its file or
  folder name in every folder, so issues, branches and claims name it the
  same way after it moves.
- Avoozl still reads a spec in another place, such as directly in the
  specs folder or in the wrong state or category. `avoozl validate`
  reports `spec.misplaced` with the path it expects. Two specs with one
  name anywhere under the specs folder report `spec.duplicate`.

```text
specs/
  todo/
    sdk/
      mapping.md
      runtime/
        requirements.md
        design.md
        tasks.md
  done/
    sdk/
      union-errors.md
```

Avoozl moves a spec between the state folders as its boxes change, in the
change that records progress. See
[Verify a landing](github-workflow.md#verify-a-landing). A commit that only
moves a spec's files, with every byte unchanged, keeps its approval, its
landed tasks and its claims.

## Tasks and order

- Start each checklist item with a stable ID in backticks, then a title
  of up to 240 characters. IDs are case-sensitive. Use letters, digits,
  periods, underscores and hyphens, starting with a letter or digit.
  Give each item a distinct ID across the specs in the tracker. For IDs
  such as `1.2` or `P1`, `validate` reports the qualified task ID, such
  as `mapping.1.2`. Use that ID for policy overrides and `--land`.
- A leaf SHALL have at least one indented, plain acceptance bullet. Size a
  worker leaf as one reviewable PR. Put conditions that must land together
  under that leaf, including edge cases the reviewer should check. Split
  work when a later task needs a separately reviewed result. The next
  leaves in the leaf's list may share its PR as a
  [set](github-workflow.md#land-related-tasks-in-one-pr). End the list
  with a group or phase, or set `tasks.<id>.tasksPerPull` to 1, to keep a
  leaf's PR to itself. A group's
  criteria live on its leaves. Tick the group once its children are all
  checked. Checkboxes inside fenced examples are ignored.
- Siblings run top to bottom, so a task waits for every task above it.
  A group ending in `(**PARALLEL**)` makes its immediate children
  eligible together and needs at least two of them, so put tasks that
  don't need each other in one. A child can be an ordinary group, which
  runs as a chain. The following sibling waits for every parallel
  branch. Phase headings inside the task list run in file order. In the
  example, `union-accept` waits for both `union-generator` and
  `union-fixtures`.
- End a leaf title with `(**MANUAL**)` when a person performs the task.
  Keep an agent-written design as an ordinary task and require a review
  on its PR in the [GitHub workflow](github-workflow.md).
- End a leaf title with `(**CI-SPEED**)` when the task makes CI faster.
  On a merge queue base, its PR may then
  [jump to the front of the queue](github-workflow.md#jump-a-pr-to-the-front-of-the-queue).
  The tag is the only way Avoozl learns that a task speeds up CI, since
  it never judges build time from a diff. `avoozl validate` refuses the
  tag on a group.
- A title can cite requirements and design sections, as in
  `Define the decoder [R1.2] (§D1)`. The validator resolves the references
  in the spec's `## Requirements` and `## Design` sections or its companion
  `requirements.md` (or `bugfix.md`) and `design.md`. Put any manual,
  parallel or CI-speed tag last. In a folder spec, clauses in a `bugfix.md` section
  headed `Unchanged behavior` also apply to its leaves.

## Require clause coverage

Set `coverage: required` in front matter when a spec's requirements are a
contract. `avoozl validate` then fails for each requirement criterion or
design section that no task cites.

```markdown
---
repo: sdk
category: SDK
coverage: required
---

# Union mapping

## Requirements

### Requirement UM1: Decode unknown variants

1. The decoder SHALL keep an unknown variant's name.
2. The decoder SHALL keep an unknown variant's value.

## Design

### D1 Unknown variant type

The generated union has an `Unknown` member.

## Tasks

- [ ] `um-decoder` Decode unknown variants [UM1.1] (§D1)
  - The decoder keeps the variant name.
```

No task cites `UM1.2`, so `avoozl validate union-mapping` prints the
diagnostic and the count, and exits 1.

```text
union-mapping
union-mapping.md:14 No task cites UM1.2 at union-mapping.md:14. Cite it from a task or remove it.
union-mapping: 1 uncovered clause
```

With `--json`, the same clause appears in `diagnostics` with code
`task.ref-uncovered` and in `uncovered`, keyed by spec name.

```json
{
  "diagnostics": [
    {
      "spec": "union-mapping",
      "file": "union-mapping.md",
      "line": 14,
      "code": "task.ref-uncovered",
      "message": "No task cites UM1.2 at union-mapping.md:14. Cite it from a task or remove it."
    }
  ],
  "uncovered": {
    "union-mapping": [
      {
        "kind": "requirement",
        "ref": "UM1.2",
        "file": "union-mapping.md",
        "line": 14
      }
    ]
  }
}
```

- A clause is a requirement criterion such as `UM1.2`, a requirement with
  no numbered criteria, a design section such as `§D1` or `§4.26`, or a
  fact row such as `F3`.
- A task covers a criterion when it cites the criterion, its requirement
  (`UM1` covers `UM1.1` and `UM1.2`) or a range that contains it
  (`UM1.1–UM1.3` covers `UM1.2`). A task covers a design section when it
  cites the section or a parent (`§4` covers `§4.26`). A fact row is
  covered only when a task cites it.
- Every leaf counts, including manual tasks. Inclusions and groups cover
  nothing. Clauses in a bugfix spec's `Unchanged behavior` section count
  as covered.
- Each spec is checked against its own files. A parent's citations don't
  cover a child's clauses, and a child's don't cover its parent's.
- `uncovered` lists each spec's uncovered clauses in file order, with or
  without `coverage: required`. Without the key, the spec adds no
  diagnostic. Any value other than `required` produces a front matter
  diagnostic.
- `chains` lists the longest prerequisite path from each task that requires
  none, as `{ "length": 5, "tasks": ["t1", "t2", "t3", "t4", "t5"] }`.
  Text output adds `chain: 5 tasks (t1 -> ... -> t5)` for a path over three
  tasks. A long chain adds no diagnostic.

## Write a spec, then run it

An SDK team can approve a parent before the detailed runtime plan exists.
These tasks go under `## Tasks` in a flat parent spec in the tracker.

```markdown
- [ ] `runtime-plan` Write the [runtime spec](runtime.md)
  - The spec names the runtime changes and tests for unknown variants.
- [ ] `runtime-work` Implement the [runtime changes](runtime.md)
- [ ] `sdk-compat` Verify runtime compatibility
  - The SDK decodes an unknown variant with the merged runtime.
```

`runtime-plan` has an acceptance bullet, so its link cites the artifact the
worker will write. That makes it an authoring task, and `avoozl validate
--json` lists `authors: ["runtime"]` on its leaf. Merging its PR approves
the child spec, so the PR needs a human sign-off whatever its `reviews`
and `landing` say. A person other than the PR author approves its head,
or a person merges it. Automatic landing and `--land` wait for that
approval. `runtime-work` includes the child's tasks at that point
in the list. Give an inclusion one link to the child's task file and no
acceptance bullets or local children. Link a child once and keep links
acyclic. A link to `runtime/notes.md` cites prose when `runtime/checks.md`
holds the child's `## Tasks`. Two distinct task files on one inclusion
produce `link.ambiguous`. Give each child its own inclusion. A future
child can use `runtime.md`, `runtime/tasks.md` or `runtime/runtime.md`
while an earlier authoring task is open.

Run `avoozl validate PARENT --json` with the parent spec's name to check
the whole plan. Validating the included child on its own produces an
`epic.parent` diagnostic. Merge the child spec PR into the tracker's
specs branch. On the next pass, its first tasks inherit `runtime-plan`
as a prerequisite and `sdk-compat` waits for the child's work to land.
Drive the parent epic so its ordering and each spec's approved revision
apply.

## Use the format with Avoozl

`specsPath` in the tracker policy selects the specs folder. In a draft-only
checkout, `specs.path` in `.avoozl.json` can select it. The default is
`.kiro/specs`. The examples here set it to `specs`.

Avoozl accepts `repo`, `category` and `coverage` in front matter at the
start of the task file. `category` selects the spec's folder, and
`coverage: required` turns on
[clause coverage](#require-clause-coverage). `repo` selects a
destination key in the tracker policy and can be omitted for a single
destination. When a parent task writes a child spec, choose a destination
whose repository is the tracker and whose base is the tracker's
`specsBranch`. That puts
the new spec on the branch Avoozl reads for approval. In the example,
the SDK repo can hold the specs and compatibility test while the child
selects the runtime repo.

A worker task's ID becomes part of its Git claim branch. Choose an ID that
Git accepts in a ref. `avoozl validate` reports `claim.invalid-id` for
consecutive dots, a trailing dot or a `.lock` suffix on a worker ID.
For example, change `runtime..fix` to `runtime-fix`. Groups and manual
tasks follow the Markdown ID rules because they have no claim branch.
Configure required checks, reviewers and landing in the
[GitHub workflow](github-workflow.md).
