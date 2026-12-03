---
repo: self
category: Specs
---

# Sort specs into todo and done folders

Avoozl keeps each spec under `todo/` until every task is ticked, then
moves it to `done/`. Inside each, specs sit in a folder named for their
`category`, so a repository with hundreds of specs stays easy to browse.

```text
specs/
  todo/
    delivery/
      base-updates.md
      issue-state.md
    review/
      review-lenses/
        requirements.md
        design.md
        tasks.md
  done/
    delivery/
      shadow-integration.md
```

When the last task of `shadow-integration` lands, the pass ticks its box
and moves `specs/todo/delivery/shadow-integration.md` to
`specs/done/delivery/shadow-integration.md` in the same progress PR. Its
issue, branches and claims keep the name `shadow-integration`.

## Requirements

Today every spec sits directly under the specs folder, and finished specs
stay beside open ones. A folder under the specs folder is always read as
one spec, so specs can't be grouped.

### Requirement SF1: Folder layout

1. Each spec MUST sit at `<specs path>/<state>/<category>/<name>.md`, or in
   the folder `<specs path>/<state>/<category>/<name>/` for a spec with
   separate files. `<state>` MUST be `todo` or `done`.
2. `<category>` MUST be the spec's `category` front matter in lower case,
   with each run of characters other than letters and digits replaced by
   `-`, and leading and trailing `-` removed.
3. A spec with no `category` MUST be refused with `spec.category-missing`.
4. `<state>` MUST be `done` when every task box in the spec is ticked, and
   `todo` otherwise.
5. A spec name MUST stay its file or folder name. Two specs with one name
   anywhere under the specs path MUST be refused with `spec.duplicate`.

### Requirement SF2: Read every place

1. Avoozl MUST read specs from both state folders, at any category.
2. A spec found anywhere else under the specs path, including directly in
   it, MUST still be read, and `avoozl validate` MUST report
   `spec.misplaced` with its expected path.
3. A spec in the wrong state or category folder MUST be read the same way
   and reported the same way.
4. `avoozl status --list` MUST NOT read the files under `done/` except for
   a spec that a `todo/` spec names as a prerequisite, and an epic whose
   final progress PR moved it to `done/` while its spec issue is still
   open.

### Requirement SF3: Moves keep identity

1. A commit that only moves a spec's files, with every file's bytes
   unchanged, MUST NOT count as a revision. The spec MUST keep its
   approval, its landed tasks and its claims.
2. A move MUST NOT reopen a completed epic.
3. Issues, markers, branches, claims and receipts MUST name a spec by its
   name, never by its path.

### Requirement SF4: Avoozl keeps specs in place

1. When a pass ticks a spec's last box, the same progress change MUST move
   the spec to `done/<category>/`.
2. When a pass finds a misplaced spec on the destination base, the next
   progress change MUST move it to its expected path. With `progress` set
   to `pull`, that change MUST be the epic's final progress PR.
3. A move MUST keep every file's bytes and MUST land by the repository's
   `landing` setting, as checkbox edits do.
4. A spec in `done/` that gains an unticked box MUST move back to
   `todo/<category>/` the same way.
5. With `progress` set to `pull`, a pass MUST tick a task on the spec
   issue as soon as its PR's landing is verified, and MUST leave the spec
   files alone until the epic is complete: every task and final
   integration has landed and any required publication is authorized.
   The pass MUST then open one progress PR holding every Markdown tick and
   folder move, and MUST close the spec issue only after that PR lands.

### Requirement SF5: New specs start in todo

1. Avoozl's authoring tasks and its prompts MUST write a new spec at
   `todo/<category>/<name>.md`.
2. `avoozl validate` MUST accept a draft spec at its expected `todo/` path.

## Design

### D1 State from the ticks

The ticks in the spec are already the committed record of what landed, so
the right folder follows from the file alone. `avoozl validate` can check
the layout offline, and a person who moves a file by hand is checked by the
same rule.

### D2 Fixed depth

Every spec sits exactly two folders below the specs path. A folder at that
depth is a spec, and a folder above it is a state or a category, so a spec
folder and a category folder can't be confused even though both hold
Markdown files.

### D3 Moves ride the progress change

Avoozl already lands checkbox edits through a progress change, by commit
or PR under the `landing` setting. Moving the file in that same change adds
no new write path and no extra PR, and it lands the tick and the move
together.

With `progress` set to `pull`, the spec issue shows each task as it lands,
so the spec files change once. The final progress PR lands every tick and
move for the epic, and the spec issue stays open until that PR lands.

Git records the move as a rename. Approval and completion read the change
with rename detection at 100% similarity, so a pure move changes nothing a
pass compares.

## Tasks

- [x] `sf-layout` Read and validate the todo and done layout [SF1.1, SF1.2, SF1.3, SF1.4, SF1.5, SF2.1, SF2.2, SF2.3] (§D1, §D2)
  - A spec at `todo/delivery/base-updates.md` and a spec folder at
    `done/review/review-lenses/` both load under their names.
  - `category: Release Notes` expects the folder `release-notes`.
  - A spec with no `category` reports `spec.category-missing`.
  - A fully ticked spec in `todo/`, a spec directly under the specs path
    and a spec in the wrong category each load and report
    `spec.misplaced` with the expected path.
  - Two specs named `base-updates` in different categories report
    `spec.duplicate`.
- [x] `sf-identity` Keep approval and completion across a move [SF3.1, SF3.2, SF3.3] (§D3)
  - Moving an approved spec with unchanged bytes keeps its approval, landed
    tasks and claims.
  - Moving a completed spec to `done/` doesn't reopen its epic.
  - A move that also edits a byte counts as a revision.
- [x] `sf-move` Move specs in the progress change [SF4.1, SF4.2, SF4.3, SF4.4, SF4.5] (§D3)
  - Ticking a spec's last box moves it to `done/<category>/` in the same
    commit or PR.
  - A misplaced spec on the base moves to its expected path on the next
    progress change.
  - A done spec that gains an unticked box moves back to `todo/`.
  - A move under `landing: "pr"` opens no PR beyond the progress PR.
  - Under `progress: "pull"`, each landed task ticks the spec issue, and
    one progress PR opens only after the epic is complete.
- [x] `sf-list` Skip done specs in the list [SF2.4]
  - `status --list` with 50 specs in `done/` reads none of them.
  - A `todo/` spec whose prerequisite is in `done/` still resolves it.
- [x] `sf-build` Author and document specs in the new layout (**PARALLEL**)
  - [x] `sf-authoring` Write new specs under todo [SF5.1, SF5.2]
    - An authoring task's assignment names `todo/<category>/<name>.md`.
    - `validate --draft` accepts a new spec at that path.
  - [x] `sf-docs` Document the layout and move this repository's specs [SF1.1, SF4.1, SF5.1] (§D1)
    - `docs/task-format.md` and `docs/github-workflow.md` describe the
      layout, the moves and the two report codes.
    - `AGENTS.md` and the prompts tell agents to write new specs under
      `specs/todo/<category>/`.
    - Every spec in this repository sits at its expected path, and
      `avoozl validate` reports no `spec.misplaced`.
