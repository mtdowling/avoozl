# Task format v1

A Task v1 spec describes work in Markdown, with a result and a way to check
it for each leaf task. In `parser/tasks.md`, the checkboxes record progress
and the list gives the order of the work.

```markdown
- [x] `p-1` Read the token table
  - Every row of `tokens.csv` becomes one token kind
- [ ] `p-2` Report unknown tokens
  - An unknown token is reported with its line and column
- [ ] `p-3` Write reports (**PARALLEL**)
  - [ ] `p-4` Write a text report
    - Each unknown token appears on its own line
  - [ ] `p-5` Write a JSON report
    - Each unknown token appears as an object
```

Task `p-2` is unblocked because `p-1` is checked. Once `p-2` is checked,
`p-4` and `p-5` are both unblocked. The group `p-3` is complete when both
report tasks are checked.

## Terms

A reader interprets the Markdown files in a supplied specs folder. The words
MUST, MUST NOT, SHOULD and MAY are used as in
[RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

| Term | Meaning |
| --- | --- |
| Spec | A named file or folder describing work (§1). |
| Task file | The one Markdown file in a spec that contains its task list. |
| Task text | The title and acceptance bullets of a task. |
| Leaf | A task with acceptance bullets and no children. A manual leaf reserves the work for a person (§4). |
| Group | A task whose children are nested in the list or supplied by a linked spec (§6). Its checkbox records their collective completion. |
| Unblocked | An open leaf whose prerequisites are all complete. |

## 1. Spec folders

The reader takes one specs folder as input. The following collection contains
three specs named `parser`, `config` and `logging`.

```text
specs/
  parser/
    tasks.md
    requirements.md
    design.md
  config.md
  logging/
    logging.md
```

- **1.1** A spec MUST be a file named `<name>.md` directly in the specs folder
  or a subfolder named `<name>`. The name is the filename without `.md` or the
  subfolder name. A reader MUST refuse a name used by both layouts.
- **1.2** A spec MUST have exactly one task file. In a spec subfolder,
  `tasks.md` holds a task list throughout the file. Any other Markdown file,
  including a flat spec named `tasks.md`, holds a task list under `## Tasks`.
  That section ends at the next level 1 or 2 heading or the end of the file.
  Other sections can supply prose and link definitions. A reader MUST ignore
  headings, checkboxes and link definitions inside fenced code blocks. It MUST
  report both filenames if two files qualify as the task file.
- **1.3** Only regular Markdown files directly in the spec belong to it.
  Readers MUST ignore symlinks, nested directories and non-Markdown files.

For example, `config.md` has one task. `## Notes` ends the task list.

```markdown
# Config

## Tasks

- [ ] `c-1` Read the settings file
  - A file with every key loads

## Notes

- [ ] Discuss a second settings file
```

## 2. Tasks

Start a task with `- [ ]` (open) or `- [x]` (complete), its ID in backticks,
and its title. Indent children beneath their parent and align siblings at the
same indentation. The nearest preceding task at a lesser indentation is the
parent. Text after the ID, including links and references, belongs to the
title.

```markdown
- [ ] `cache-drop` Drop stale entries
  - A stale entry is gone after one read,
    including when a second reader holds the file open.
  - A fresh entry is still present.
```

- **2.1** Each task MUST have a nonempty title and an ID in a code span. The
  entire ID MUST match `[A-Za-z0-9][A-Za-z0-9._-]*`. IDs compare exactly,
  including case. For example, `p-2` and `P-2` are distinct IDs.
- **2.2** Task IDs MUST be unique across all specs in the supplied folder. A
  reader MUST identify both occurrences of a duplicate by task file and line.
- **2.3** A task MUST NOT have a sub-bullet whose text starts with `$`.
- **2.4** A leaf MUST have at least one plain sub-bullet. Each such bullet
  describes one checkable result. More deeply indented continuation lines
  belong to that bullet. Together the bullets say what completion means.
- **2.5** A group MUST NOT have acceptance bullets. Its children supply the
  results that determine its completion.

## 3. Order

At the top level of the parser example, `p-1` precedes `p-2`, which precedes
`p-3`. The tag on `p-3` allows either report to be completed first. A task
listed after `p-3` waits for both reports.

- **3.1** Siblings are ordered from top to bottom. Each sibling depends on
  completion of the preceding sibling, except in a parallel group (§3.3).
  Children inherit their group's prerequisites. A task after a group depends
  on completion of the whole group, including nested groups.
- **3.2** A group MUST be checked exactly when all its children are checked.
  A reader MUST report an inconsistent group checkbox.
- **3.3** A group whose title ends with `(**PARALLEL**)` adds no ordering
  between its immediate children. Each can be unblocked as soon as the
  group's prerequisites are complete.
- **3.4** Each nested group determines the order of its own children. A
  serial group inside a parallel group still orders its children top to bottom.
- **3.5** A parallel group's title MUST end with exactly `(**PARALLEL**)`, and
  it MUST have at least two local children. A reader MUST refuse a tagged leaf, a
  tagged group with fewer than two children, or another parenthesized or bold
  use of the word `parallel`, regardless of case.
- **3.6** Level 2 headings in a folder's `tasks.md` and level 3 headings under
  `## Tasks` start phases. Phases are ordered. The first tasks in a phase
  depend on completion of the preceding phase.

## 4. Manual tasks

End a leaf's title with `(**MANUAL**)` to reserve the work for a person.

```markdown
- [ ] `m-1` Sign off the package (**MANUAL**)
  - The owner has read the release notes
- [ ] `m-2` Publish the package
  - The package appears in the catalog
```

- **4.1** An open manual leaf is unblocked under the same dependency rules
  as any other leaf. A person completes it and checks its box. In the example,
  `m-1` is unblocked and `m-2` waits for its checkbox.
- **4.2** The manual tag MUST appear exactly as `(**MANUAL**)` at the end of
  a leaf's title. A reader MUST refuse a tagged group or another parenthesized
  or bold use of the word `manual`, regardless of case.

## 5. Front matter

A Markdown file may start with a metadata block. For example, a file can
start with `---`, a line containing `audience: editors`, and a closing `---`.

- **5.1** A front-matter block starts with `---` on the first line and ends
  with `---` or `...` on a line of its own. A reader MUST skip the complete
  block when reading tasks, headings and link definitions. Metadata keys and
  values have no Task v1 meaning. An unfamiliar key does not invalidate a spec.

## 6. Linked specs

A task can include another spec's task list as its children. In
`parser/tasks.md`, both titles below link to the same file.

```markdown
- [ ] `report-spec` Write the [reports] spec
  - The spec defines both output formats
- [ ] `report-build` Implement [reports]
- [ ] `report-publish` Publish the reports
  - Both files appear in the output directory

[reports]: ../reports/tasks.md
```

`report-spec` has its own acceptance bullet, so the link is a citation.
`report-build` has no acceptance bullet and takes its children from
`reports/tasks.md`. `report-publish` waits for all of them.

- **6.1** Resolve inline and reference-style Markdown links in a title
  relative to the containing task file. A link to a spec's exact task file
  supplies children when the item has no acceptance bullets. This item is a
  *spec group*. A link to ordinary prose supplies no children. With acceptance
  bullets, title links are citations. Both layouts can link to either layout.
- **6.2** The linked tasks inherit the parent group's prerequisites. Their own
  phases, nesting and list order determine their dependencies.
- **6.3** A resolved spec group's box MUST reflect completion of the linked
  task list under §3.2. Report a mismatch at the parent group.
- **6.4** A reader MUST refuse a group that links distinct task files, mixes
  linked and local children, or includes a spec already included by another
  group in the collection. It MUST refuse cycles, including self-inclusion,
  and identify the path, for example `parser → reports → parser`.

  When the target spec is absent, a flat `<name>.md`, `<name>/tasks.md` or
  `<name>/<name>.md` can name its future task file. A missing task file is
  an error unless an earlier sibling is still open
  and can create it. In that case the group is unresolved and MUST remain
  open. Work that depends on it stays blocked until the target exists and
  its tasks are complete.
- **6.5** A task MUST NOT name a task ID from another spec. Express order
  between specs by ordering the groups that include them.

## Conformance

Given a specs folder, a conforming reader can report the tasks, acceptance
bullets, groups, prerequisite relationships, checkbox states and unblocked
leaves using only the files. It MUST report invalid input with the rule it
violates and the location that lets the author correct it.

Readers implement §§1–5. A reader that supports linked specs also implements
§6. A reader without that feature MUST report an unsupported spec group at its
title. A citation on a leaf remains valid. See the
[file-only reader cases](../workflow-kit/task-format/README.md) for inputs and
expected results.
