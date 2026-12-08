---
category: Skills
---

# One spec format

Avoozl reads one spec format, the list form Nupp uses: one file per spec
at `specs/todo/<category>/<name>.md`, moved to `specs/done/<category>/`
when every task has landed. The design doc and Kiro spec formats go away,
and Avoozl's own specs move into list form.

## Requirements

- R1. spec-to-issues SHALL read list form only. Its design doc and Kiro
  spec rules, the `Chunk:` rule and their examples SHALL be gone, and
  one list form example SHALL remain.
- R2. A spec under `specs/done/` SHALL make no issues and no graph.
- R3. The lenses, the work loop and the `Minimal` workflow SHALL count a
  `.md` file under `specs/` as a spec file, and nothing else.
- R4. The README, AGENTS.md, `skill/rules.md`, `skill/doors.md` and the
  issue writer SHALL describe list form only, and AGENTS.md SHALL say a
  proposed spec goes at `specs/todo/<category>/<name>.md` on
  `spec/<name>`.
- R5. Avoozl's own specs SHALL move from `design/` into list form under
  `specs/`, and `design/` and `.kiro/specs/` SHALL be gone. No issue SHALL
  be made twice or reopened by the move.

## Design

### The format

The format is the one in
[Read a list form spec](../../../skill/spec-to-issues/SKILL.md#read-a-list-form-spec):
a `## Tasks` section of nested checkbox items, each starting with a
backtick slug. Nesting makes groups, a group's children run in order
unless it ends in `(**PARALLEL**)`, a leaf's plain bullets are its
acceptance, and `(**MANUAL**)` marks a task a person does. A spec may
also have front matter, `## Requirements` and `## Design` sections. A
leaf title may cite requirements, such as `(R2)`, for the design lens's
coverage rule.

Chunks were a design doc feature. Without them, a big spec groups its
work through sets and a small one through one PR per spec, both set by
`CHUNK_MAX`.

### Moving Avoozl's specs

- `design/minimal-cut.md`, `design/shallow-stacks.md` and
  `design/stack-docs.md` are done. Each goes to
  `specs/done/skills/<name>.md` in list form, every box ticked. A done
  spec makes no issues, so their closed issues stay as they are.
- `design/nupp-ready.md` goes to `specs/done/skills/nupp-ready.md` when
  all its issues are closed at the move. Otherwise it goes to
  `specs/todo/skills/nupp-ready.md` with `projected: true` in its front
  matter. Every task whose issue closed as completed has its box ticked,
  each task of a chunk issue included, so the projection skips it.
- For each open issue, the move PR's graph comment `Changes` list names
  its old ID and new slug. Right after the merge, before the re-sync, the
  session edits that issue's `<!-- spec:PATH task:ID -->` marker to the
  new path and slug. The re-sync then matches every open issue, edits its
  title, body and blocked-by links to the new graph, and creates nothing.
  A second re-sync writes nothing.
- Each task keeps its requirement citations in its title. Slugs are new,
  short and kebab-case, unique in the spec.
- `.kiro/specs/skill-examples/` is deleted. Its issues are closed.

## Tasks

- [ ] `list-only` Read and check list form only (**PARALLEL**)
  - [ ] `list-only-reader` Make spec-to-issues read list form only (R1) (R2)
    - Door: one-way: deletes the design doc and Kiro spec formats, which the owner chose.
    - `skill/spec-to-issues/SKILL.md` has no design doc, Kiro spec or `Chunk:` rule, and no Kiro group split, including the group and `PRs:` line text that names those formats.
    - It says a spec under `specs/done/` makes no issues and no graph.
    - `skill/spec-to-issues/examples/` holds only `list.md`, and no link in the skill points at a deleted example.
    - `.kiro/specs/skill-examples/` is gone.
  - [ ] `list-only-checks` Count only specs under specs/ as spec files (R3)
    - Door: one-way: narrows which files the `Minimal` workflow, which other repositories install, counts as specs.
    - `skill/lens-review/SKILL.md`, `skill/lens-review/briefs/design.md` and `skill/work-loop/SKILL.md` pick and check only `.md` files under `specs/` as specs, with no design doc, Kiro or chunk issue rule left.
    - `.github/workflows/minimal.yml` and `skill/repo-setup/minimal.yml` count only a `.md` file under `specs/` as a spec file, and the two files are equal.
  - [ ] `list-only-docs` Describe list form only in the docs (R4)
    - `README.md`'s `## Spec formats` describes list form only, with its example, and no link points at a deleted file.
    - `AGENTS.md` says a proposed spec goes at `specs/todo/<category>/<name>.md` on a `spec/<name>` branch.
    - `skill/rules.md`, `skill/doors.md`, `skill/issue-writer/SKILL.md` and `README.md` name no design doc, Kiro spec or chunk issue, and `CHUNK_MAX` reads as the cap on a set. `skill/doors.md` shows the `Door:` line as a list form bullet.
- [ ] `move-specs` Move Avoozl's specs into list form (R5)
  - `design/` is gone, and each of its four specs is a list form file under `specs/todo/skills/` or `specs/done/skills/`, as the design's "Moving Avoozl's specs" says.
  - Each task whose issue closed as completed, chunk members included, has its box ticked.
  - Each moved spec parses with no refusal by the skill at the PR's head.
  - When `nupp-ready` stays under `specs/todo/`, the PR has its graph comment, whose `Changes` list names each open issue's old ID and new slug. After the merge, every open issue's marker names the new path and slug, the re-sync creates no issue, and a second re-sync writes nothing.
