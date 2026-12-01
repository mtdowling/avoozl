# Task format v1

A spec is a Markdown file or folder whose task list says what to build, in
what order, and how each result is checked. Any program can read the format,
and [Workflow v1](github-workflow.md) says how runners approve, claim and land
its tasks.

```markdown
---
repo: widget
---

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

Task `p-1` is done, so `p-2` is next. Both report tasks can run once `p-2` is
done, and `p-3` is checked when both of them are.

Rule numbers are shared with Workflow v1, which continues from section 7. The
words MUST, MUST NOT, SHOULD and MAY are used as in
[RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

## Terms

| Term | Meaning |
| --- | --- |
| Reader | A program that reads specs, such as a runner, a linter or an editor. A reader that refuses a spec reports why and treats the spec as invalid. |
| Runner | A reader that also does the tasks, as [Workflow v1](github-workflow.md) describes. |
| Spec | A file or subfolder of the specs folder (1). |
| Task file | The file that holds a spec's tasks: its `tasks.md`, or its one file with a `## Tasks` heading (1.2). |
| Spec text | The contents of the spec files in 1.2, read as if all task boxes were open. Checking a box records progress. |
| Task text | A task's title and acceptance bullets. |
| Leaf | A task with no children. |
| Group | A task with children. |
| Spec group | A task whose title links another spec's task file (6.1). |
| Parent spec | A spec that has a spec group. |

## 1. Spec folders

A repository keeps its specs in one specs folder, `.kiro/specs` unless the
runner is told otherwise. Mix single files and subfolders in the same folder.
Use each spec name once.

```text
.kiro/specs/
  parser/
    tasks.md          the tasks
    requirements.md   optional
    design.md         optional
  config.md           one file directly in the specs folder
  logging/
    logging.md        one file inside its own folder
```

In a single-file spec, put tasks under `## Tasks` and phases under `###`
headings (3.6). Requirement and design references resolve within the same
file, under `## Requirements` and `## Design`. The name of a flat
spec is its filename without `.md`. The name of a folder-based spec is its
folder name. A reader MUST refuse a name used by both forms.

```markdown
---
repo: widget
---

# Config

Settings load from one file.

## Tasks

### Load

- [x] `c-1` Read the file
  - A file with every key loads
- [ ] `c-2` Report unknown keys
  - An unknown key is reported with its path

## Notes

The file is read once at start.
```

Here, `c-1` is done, `c-2` is ready, and `## Notes` ends the task list.

- **[1.1](github-workflow-scenarios.md#rule-11)** A spec MUST be one file named
  `<name>.md` directly in the specs folder or a subfolder named `<name>`. The
  same specs folder MAY contain both layouts. A reader MUST refuse a name that
  uses both layouts.
- **[1.2](github-workflow-scenarios.md#rule-12)** A spec MUST have exactly one
  task file. A reader reads tasks from one of these places.

  - In a spec subfolder with `tasks.md`, the whole file is the task list.
  - For a file directly in the specs folder, or a file in a spec subfolder
    without `tasks.md`, use its `## Tasks` heading outside code fences. Read
    up to the next level 1 or level 2 heading, or the end of the file.

  Treat the remaining Markdown in the spec as prose for approvers and agents.
  A reader MUST refuse a folder that has both a `tasks.md` and a file with a
  `## Tasks` heading, or two files with that heading. It MUST name both files.
- **[1.3](github-workflow-scenarios.md#rule-13)** Files in subfolders, files
  that are not Markdown, and symlinks are not part of the spec.

## 2. Tasks

Start each task with `- [ ]` (open) or `- [x]` (done), followed by its ID and
title. List the results someone can check beneath each leaf task.

```markdown
- [ ] `cache-drop` Drop stale entries
  - A stale entry is gone after one read
```

Text after the title, such as a requirement reference, is part of the title.

- **[2.1](github-workflow-scenarios.md#rule-21)** A task MUST have an ID in a
  code span, followed by a title. The ID matches `[A-Za-z0-9][A-Za-z0-9._-]*`,
  such as `parse`, `p-2`, `P-4` or `1.2`. IDs compare exactly, including case. A
  reader MUST refuse a task whose ID is not in a code span, such as
  `- [ ] p-2 Report unknown tokens`.
- **[2.2](github-workflow-scenarios.md#rule-22)** A task ID MUST be unique
  across a repository's specs. A reader MUST refuse a spec that repeats one.
- **[2.3](github-workflow-scenarios.md#rule-23)** A task MUST NOT carry a
  sub-bullet that starts with `$`. A reader MUST refuse a spec that does.
- **[2.4](github-workflow-scenarios.md#rule-24)** A leaf MUST have at least one
  plain sub-bullet. Each plain sub-bullet is one result someone can check, and
  together they say what done means.
- **[2.5](github-workflow-scenarios.md#rule-25)** A group MUST NOT have a plain
  sub-bullet.

## 3. Order

List tasks in the order they need to finish. Nest tasks that can run together
under a group marked `(**PARALLEL**)`.

```markdown
- [ ] `p-1` Read the token table
  - Each row defines one token kind
- [ ] `p-2` Report unknown tokens
  - Each unknown token has a line and column
- [ ] `p-3` Write reports (**PARALLEL**)
  - [ ] `p-4` Write a text report
    - Each unknown token appears on its own line
  - [ ] `p-5` Write a JSON report
    - Each unknown token appears as an object
- [ ] `p-6` Publish both reports
  - Both files appear in the output directory
```

Task `p-1` runs first, then `p-2`. Tasks `p-4` and `p-5` wait for `p-2` and
can run side by side. Task `p-6` waits for both reports.

<details>
<summary>Example of two teams working in parallel</summary>

The web and API teams can audit at the same time. Each team verifies its own
findings before the combined report is published.

```markdown
- [ ] `audit-split` Define the audit surfaces
  - Each surface has an owner and an acceptance checklist
- [ ] `audit` Audit each surface (**PARALLEL**)
  - [ ] `audit-web` Web lane
    - [ ] `audit-web-find` Audit the web surface
      - Every web finding names the affected route
    - [ ] `audit-web-verify` Verify the web findings
      - Every web finding is reproduced or withdrawn
  - [ ] `audit-api` API lane
    - [ ] `audit-api-find` Audit the API surface
      - Every API finding names the affected operation
    - [ ] `audit-api-verify` Verify the API findings
      - Every API finding is reproduced or withdrawn
- [ ] `audit-merge` Publish the audit report
  - The report contains the verified findings from both lanes
```

List order and nesting express these dependencies. Dependency bullets starting
with `$` are invalid under 2.3.

</details>

- **[3.1](github-workflow-scenarios.md#rule-31)** Tasks at the same level run
  from top to bottom. Each task MUST wait for the one above it to finish. If
  the preceding task is a group, that includes every task inside the group.
- **[3.2](github-workflow-scenarios.md#rule-32)** A runner MUST NOT claim or
  work a group. Its box MUST be checked when all children are checked
  and open otherwise. A reader MUST refuse an inconsistent spec. Two
  children can land independently, each before the other's tick is visible. If
  their merge leaves all children checked and the group open, the runner that
  reads the merged base SHOULD check the group's box in a separate commit that
  changes only that box.
- **[3.3](github-workflow-scenarios.md#rule-33)** A group's children run in
  order, unless its title ends with `(**PARALLEL**)`. The children of a tagged
  group run side by side, and each waits for what the group waits for.
- **[3.4](github-workflow-scenarios.md#rule-34)** A nested group runs its
  children in order unless its own title carries the tag, even inside a parallel
  group.
- **[3.5](github-workflow-scenarios.md#rule-35)** To mark a group as parallel,
  its title MUST end with exactly `(**PARALLEL**)`, and it must have at least
  two children. A reader MUST refuse a tagged leaf or a tagged group with
  fewer than two children. It also refuses any other use of the word
  `parallel` in parentheses or bold, regardless of case.
- **[3.6](github-workflow-scenarios.md#rule-36)** `##` headings in `tasks.md`,
  and `###` headings under a single file's `## Tasks`, are phases, and phases
  run in order. The first task of a phase MUST wait for every task of the phase
  above it.

## 4. Manual tasks

End a task title with `(**MANUAL**)` to reserve it for a person. Here, the
release waits for the owner to review the notes and check the box.

```markdown
- [ ] `m-2` Sign off the package (**MANUAL**)
  - The owner has read the release notes
```

- **[4.1](github-workflow-scenarios.md#rule-41)** A leaf whose title ends with
  `(**MANUAL**)` is a manual task. A runner MUST NOT offer it as ready and MUST
  NOT give it to an agent. A person does it and ticks it on its done branch
  ([Workflow v1 18.1](github-workflow.md#18-done-tasks)). Tasks that depend on
  it wait for that tick.
- **[4.2](github-workflow-scenarios.md#rule-42)** The title of a manual leaf
  MUST end with exactly `(**MANUAL**)`. A reader MUST refuse a group with this
  tag. It also refuses other forms of the word `manual` in parentheses or
  bold, regardless of case.

## 5. Front matter

Which repository does the spec change? Set `repo` in the file's front matter.
The parser example uses `repo: widget`.

- **[5.1](github-workflow-scenarios.md#rule-51)** A spec's front matter MUST
  use only the keys `category` and `repo`. Use `category` to group specs in a
  listing. Use `repo` to identify the repository the spec changes. A reader
  MUST refuse any other key.
- **[5.2](github-workflow-scenarios.md#rule-52)** A spec MUST change one
  repository. A change across repositories is one spec per repository, linked
  from a parent spec (6).
- **[5.3](github-workflow-scenarios.md#rule-53)** A runner that runs specs for
  more than one repository MUST refuse a spec with no `repo`.

## 6. Linked specs

Link to another spec's task file in a parent task title. Use an inline or
reference-style Markdown link. Here, the first task writes the reports spec
and the second runs it. The parent is a single file in the specs folder.

```markdown
- [ ] `report-spec` Write the report spec
  - The report spec defines both output formats
- [ ] `report-build` Implement [reports]

[reports]: reports/tasks.md
```

- **[6.1](github-workflow-scenarios.md#rule-61)** A task whose title links a
  spec's task file is a spec group. Resolve the link relative to the parent
  task file. Both flat and folder-based specs can link to either layout. Its children are the linked spec's tasks.
  In the example, `report-spec` is a leaf and `report-build` is a spec group. A
  link to an ordinary document leaves the task as it is.
- **[6.2](github-workflow-scenarios.md#rule-62)** A linked spec's tasks MUST
  wait until the parent group's prerequisites are done and the linked spec is
  approved. Within the linked spec, its own task order determines which tasks
  are ready.
- **[6.3](github-workflow-scenarios.md#rule-63)** Check the parent group's box
  when all tasks in the linked spec are checked. If both task files are on the
  same specs branch, the commit that checks the last linked task SHOULD also
  check the parent group. Otherwise, record the parent's tick in a separate
  commit. For work on an integration branch, read each linked task's checkbox
  on its own done branch. Once all are done, check the group on the parent's
  done branch. The checkbox updates follow
  [Workflow v1 7.5](github-workflow.md#7-approval), including across
  repositories. They require no new approval and grant none.
- **[6.4](github-workflow-scenarios.md#rule-64)** A reader MUST refuse a spec
  group in any of these cases.

  - The group has sub-items of its own.
  - The same repository links the spec as a group more than once.
  - The link points to a missing spec. Allow this last case if an
    earlier task in the same list is still open. That task can create the spec.
- **[6.5](github-workflow-scenarios.md#rule-65)** A task MUST NOT name a task of
  another spec. Order across specs is the order of spec groups in a parent.

## Conformance

A conforming reader follows sections 1 to 5. A reader that supports linked
specs also follows section 6. Without it, the reader refuses a spec that has a
spec group. The [workflow kit](../workflow-kit/README.md) checks these rules
with the rest of Workflow v1 (see
[Kit coverage](github-workflow.md#kit-coverage)).
