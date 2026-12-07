# Avoozl

Avoozl turns a reviewed spec into GitHub issues that agent sessions work
through on their own. GitHub holds every piece of state, and a ruleset
blocks each merge until CI and fresh reviews pass. There is no Avoozl code:
four agent skills do the work, under the shared
[session rules](skill/rules.md).

```sh
gh issue list --repo mtdowling/avoozl --label minimal-test
```

```mermaid
graph LR
  spec["Spec PR"] --> graph_comment["Graph comment"]
  graph_comment --> issues["Task issues"]
  issues --> claim["task/n claim"]
  claim --> pr["Task PR"]
  pr --> checks["CI and lens statuses"]
  checks --> merge["Merge"]
  merge --> closed["Issue closed"]
```

1. **Specs become issues.** A spec PR carries a design doc or a Kiro spec,
   as [Spec formats](#spec-formats) says. The
   [spec-to-issues](skill/spec-to-issues/SKILL.md) skill posts its issue
   graph on the PR, and after the merge creates one issue per task, with
   blocked-by links.
2. **Sessions run the work loop.** Any number of agent sessions run the
   [work-loop](skill/work-loop/SKILL.md) skill. Each turn reads live state,
   claims a ready issue with a create-only `task/<n>` branch, builds it,
   and turns on auto-merge. A task may start on its blocker's open PR, as
   [Stacked PRs](#stacked-prs) says.
3. **Lenses review in a fresh context.** The
   [lens-review](skill/lens-review/SKILL.md) skill runs each lens as a
   subagent that never saw the work. A lens posts a review and a
   `lens/<name>` status. The doors lens holds back public surface no spec
   named, by the rules in [skill/doors.md](skill/doors.md).
4. **The ruleset blocks merges.** [The ruleset](#the-ruleset) on
   `exp/minimal` requires CI on three systems and every `lens/*` status.

A small goal with no spec becomes one issue through the
[issue-writer](skill/issue-writer/SKILL.md) skill.

## Skills

A new loop session starts with the work-loop skill. A spec author runs the
spec-to-issues skill on the spec PR.

| Skill | Path | Purpose |
|---|---|---|
| [work-loop](skill/work-loop/SKILL.md) | `skill/work-loop/` | Claim, build and land ready task issues, unattended. |
| [spec-to-issues](skill/spec-to-issues/SKILL.md) | `skill/spec-to-issues/` | Post a spec's issue graph, then create its task issues. |
| [lens-review](skill/lens-review/SKILL.md) | `skill/lens-review/` | Review one PR as a design, code or doors lens. |
| [issue-writer](skill/issue-writer/SKILL.md) | `skill/issue-writer/` | Turn a one-line ask with no spec into one task issue. |

## Install the skills

Each skill is a folder under `skill/` with a `SKILL.md` and an
`agents/openai.yaml`. Link or copy the folders into the harness's skills
folder: `.agents/skills/` for Codex, `.claude/skills/` for Claude Code and
`.kiro/skills/` for Kiro. Claude Code and Kiro list a skill by the `name`
and `description` in its `SKILL.md`. Codex also reads
`agents/openai.yaml` for its display name, short line and default prompt:

```yaml
interface:
  display_name: "Work loop"
  short_description: "Claim, build and land task issues unattended"
  default_prompt: "Use $work-loop to work this repository's task issues until every one is closed."
```

The shared files `skill/doors.md` and `skill/rules.md` sit beside the
folders, so link the whole `skill/` folder when the harness allows it.

## Stacked PRs

A task whose only open blocker has a green, lens-passing PR may start on
top of that PR, one level deep. Its PR is the upper PR of a stack.

- Its base is the lower PR's `task/<n>` branch, so its diff holds only its
  own change, and its body says `Stacked on #N`.
- GitHub shows the two PRs in one native stack, created through its
  stacks API. When the lower PR merges, GitHub retargets the upper PR to
  `exp/minimal` and replays its change on the lower PR's squash commit.
  When it doesn't retarget, the session sets the base itself.
- GitHub refuses auto-merge on a PR in a stack. A session merges each one
  through the asynchronous merge, pinned to its tested head, once its base
  is `exp/minimal` and its checks pass: no ruleset guards a `task/<n>`
  branch.
- While the lower PR is open, a session updates the upper PR by merging
  the lower branch into it. Sessions never rebase or force push; the one
  rewrite is GitHub's own, on the retarget.

The work-loop skill's [Shallow stacks](skill/work-loop/SKILL.md#shallow-stacks)
and [Native stacks](skill/work-loop/SKILL.md#native-stacks) sections have
the full rules.

## Spec formats

The spec-to-issues skill reads two formats. Both name each task with a
stable ID that never changes, so a re-sync can match issues to tasks.

### Design doc

A Markdown file under `design/` with a `## Tasks` section. Each task is a
level-3 heading with an ID and a title, a `Depends on:` line, an optional
`Door:` line and acceptance bullets.

```markdown
## Tasks

### T1 Parse the changelog (R2)

Depends on: none

- `parseChangelog` returns one entry per `## ` heading in `CHANGELOG.md`.

### T2 List the versions on the page (R1)

Depends on: T1

- `/releases` lists each entry, newest first.
```

`Depends on:` is the only order. A task may cite requirements, such as
`(R2)`, and the design lens checks that every requirement has a task. See
the [design doc example](skill/spec-to-issues/examples/design.md).

### Kiro spec

A folder `.kiro/specs/<name>/` with `requirements.md`, `design.md` and
`tasks.md`. Each top-level task `- [ ] N. Title` becomes one issue, `KN`,
and its sub-tasks `- [ ] N.M Title` become that issue's checklist. A task
waits on the one above it unless a `- Depends on: 1, 3` detail bullet says
otherwise. `_Requirements: 1.2_` lines cite acceptance criteria, whose
text becomes part of the issue's acceptance. The issue tracks progress:
the skill never ticks `tasks.md`. See the
[Kiro example](skill/spec-to-issues/examples/kiro/tasks.md).

### One-way doors

A `Door: one-way: <why>` line marks a task that adds, changes or removes a
public surface, such as a CLI flag, an export or a config key. Its issue
gets the `one-way-door` label. [skill/doors.md](skill/doors.md) has the
rules.

## Labels and markers

Labels say what a session may do with an issue, and HTML comment markers
tie issues, PRs and reviews together.

| Label | Meaning |
|---|---|
| `minimal-test` | A task issue the work loop may take. |
| `spec:<name>` | The spec the issue comes from. |
| `one-way-door` | The task changes a public surface. |
| `hold` | Sessions push nothing for the issue until a person removes it. |
| `needs-human` | A person must decide before work goes on. |
| `stale` | Its claim had no push for `STALE_HOURS`, so another session may take it over. |

| Marker | Where | Meaning |
|---|---|---|
| `<!-- spec:PATH task:ID -->` | issue body | the task the issue holds |
| `<!-- order:N -->` | issue body | its place in the spec's file order |
| `<!-- task-issue: N -->` | PR body | the issue the PR works |
| `<!-- claimed-by: SESSION -->` | PR body | the session holding the claim |
| `<!-- lens:NAME head:SHA verdict:V -->` | review | a lens result |
| `<!-- spec-to-issues graph -->` | spec PR comment | the reviewed issue graph |
| `<!-- minimal-agent -->` | any | written by a session or a lens |

A comment on a task issue without `<!-- minimal-agent -->` is a person
steering the task. The work-loop skill follows it and replies.

A stacked PR's body also has a plain `Stacked on #N` line, which names its
lower PR. See [Stacked PRs](#stacked-prs).

## The ruleset

A repository ruleset on `exp/minimal` blocks every merge until these
statuses pass on the PR's head. It also requires a PR, allows only squash
merges and refuses force pushes and deletion.

| Status | Posted by |
|---|---|
| `test (ubuntu-latest)`, `test (macos-latest)`, `test (windows-latest)` | the `Test Avoozl` workflow |
| `lens/design` | the design lens, on a spec PR |
| `lens/code` | the code lens, on a PR that changes anything but specs |
| `lens/doors` | the doors lens, on every PR |
| `spec/graph` | the spec-to-issues skill, once the graph comment matches the head |

The `Minimal` workflow (`.github/workflows/minimal.yml`) marks the
statuses a PR doesn't need as passed, so one ruleset fits spec PRs and
code PRs. Everyone with write access is trusted, so the ruleset checks
which statuses passed, not who posted them. Statuses belong to one
commit: a new push needs new lens passes.

The branch doesn't need to be up to date with `exp/minimal`, so a PR that
is only behind still merges. Auto-merge lands each PR once its statuses
pass.

```sh
gh api repos/mtdowling/avoozl/rulesets --jq '.[] | [.id, .name] | @tsv'
```
