# Avoozl

Avoozl turns a reviewed spec into GitHub issues that agent sessions work
through on their own. GitHub holds every piece of state, and a ruleset
blocks each merge until CI and fresh reviews pass. There is no Avoozl code:
five agent skills do the work, under the shared
[session rules](skill/rules.md).

```sh
gh issue list --repo mtdowling/avoozl --label task
```

1) A person opens a spec PR.
2) [spec-to-issues](skill/spec-to-issues/SKILL.md) posts the graph comment.
3) A person merges the spec PR, and spec-to-issues opens the task issues.
4) A [work-loop](skill/work-loop/SKILL.md) session claims a `task/<n>` branch.
5) The work-loop session opens the task PR.
6) GitHub Actions runs CI, and [lens-review](skill/lens-review/SKILL.md)
   posts the `lens/*` statuses.
7) GitHub auto-merges the PR once [the ruleset](#the-ruleset) passes.
8) GitHub closes the issue.

1. **Specs become issues.** A spec PR carries a list form spec, as
   [Spec formats](#spec-formats) says. The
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
   named, by the rules in [skill/doors.md](skill/doors.md). A repository
   may add rules to a lens, as [Lens addenda](#lens-addenda) says.
4. **The ruleset blocks merges.** [The ruleset](#the-ruleset) on
   `main` requires CI on three systems and every `lens/*` status.

A small goal with no spec becomes one issue through the
[issue-writer](skill/issue-writer/SKILL.md) skill, or a PR with no issue
when it is a small fix, as [No-issue fixes](#no-issue-fixes) says. The
[repo-setup](skill/repo-setup/SKILL.md) skill readies a repository for all
of this once.

## Skills

A new loop session starts with the work-loop skill. A spec author runs the
spec-to-issues skill on the spec PR. A repository admin runs the
repo-setup skill once, before the first spec.

| Skill | Path | Purpose |
|---|---|---|
| [work-loop](skill/work-loop/SKILL.md) | `skill/work-loop/` | Claim, build and land ready task issues, unattended. |
| [spec-to-issues](skill/spec-to-issues/SKILL.md) | `skill/spec-to-issues/` | Post a spec's issue graph, then create its task issues. |
| [lens-review](skill/lens-review/SKILL.md) | `skill/lens-review/` | Review one PR as a design, code or doors lens. |
| [issue-writer](skill/issue-writer/SKILL.md) | `skill/issue-writer/` | Turn a one-line ask with no spec into one task issue. |
| [repo-setup](skill/repo-setup/SKILL.md) | `skill/repo-setup/` | Plan and apply the labels, workflows, settings and ruleset a repository needs. |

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

Each harness looks for skill folders directly inside its skills folder, so
never link `skill/` one level down, such as `.claude/skills/avoozl`. The
skills read the shared files `rules.md` and `doors.md` from beside their
own folders, so those go in the same folder. Set `AVOOZL` to the absolute
path of an Avoozl clone and run the commands from the project that gets
the skills.

When the harness's skills folder doesn't exist yet, link the folder itself
to `skill/`:

```sh
AVOOZL=/path/to/avoozl
mkdir -p .agents && ln -s "$AVOOZL/skill" .agents/skills    # Codex
mkdir -p .claude && ln -s "$AVOOZL/skill" .claude/skills    # Claude Code
mkdir -p .kiro && ln -s "$AVOOZL/skill" .kiro/skills        # Kiro
```

When it already exists, keep its entries and link each skill folder and
shared file into it. Set `SKILLS` to `.agents/skills` for Codex,
`.claude/skills` for Claude Code or `.kiro/skills` for Kiro:

```sh
AVOOZL=/path/to/avoozl
SKILLS=.claude/skills
for f in work-loop spec-to-issues lens-review issue-writer repo-setup rules.md doors.md; do
  ln -s "$AVOOZL/skill/$f" "$SKILLS/$f"
done
```

The repo-setup folder also holds the two workflow files it copies into a
repository, `minimal.yml` and `lens-gate.yml`, so install that folder
whole.

Start the work-loop skill in your harness.

- In Codex, include `$work-loop` in your prompt.
- In Claude Code, type `/work-loop` or name the `work-loop` skill in your
  prompt.
- In Kiro, name the `work-loop` skill in your prompt.

Claude Code adds a `Co-Authored-By` trailer to its commits by default.
To follow the [repository's no-attribution rule](AGENTS.md), add this to
your Claude Code settings. The empty strings remove the default trailer
and PR attribution text. `sessionUrl` also disables links in commits and
PRs from cloud and Remote Control sessions.

```json
{
  "attribution": {
    "commit": "",
    "pr": "",
    "sessionUrl": false
  }
}
```

Run repo-setup's plan step first. It prints each write it would make and
marks the one-way ones, and the skill stops for a person's yes before each
one-way write unless its caller says the owner approved setup for that
repository. A second run on a repository it set up plans nothing.

## Stacked PRs

A task whose only open blocker has a green, lens-passing PR may start on
top of that PR, one level deep. Its PR is the upper PR of a stack.

- Its base is the lower PR's `task/<n>` branch, so its diff holds only its
  own change, and its body says `Stacked on #N`.
- GitHub shows the two PRs in one native stack, created through its
  stacks API. When the lower PR merges, GitHub retargets the upper PR to
  `main` and replays its change on the lower PR's squash commit.
  When it doesn't retarget, the session sets the base itself.
- GitHub refuses auto-merge on a PR in a stack. A session merges each one
  through the asynchronous merge, pinned to its tested head, once its base
  is `main` and its checks pass: no ruleset guards a `task/<n>`
  branch.
- While the lower PR is open, a session updates the upper PR by merging
  the lower branch into it. Sessions never rebase or force push; the one
  rewrite is GitHub's own, on the retarget.

The work-loop skill's [Shallow stacks](skill/work-loop/SKILL.md#shallow-stacks)
and [Native stacks](skill/work-loop/SKILL.md#native-stacks) sections have
the full rules.

## Sets and one PR per spec

Small parallel siblings would each pay a full CI run and lens round, so a
session builds several issues in one PR.

- **Sets.** After it claims its pick, a session takes in the other ready
  issues of the same spec and group, up to `CHUNK_MAX` issues, the cap on
  a set, each by a create-only `task/<m>` ref. A group is a leaf's parent
  item, or the spec's top level for a top-level leaf. A PR under
  `SMALL_PR_LINES` changed lines takes in another ready sibling before
  it is marked ready.
- **One PR per spec.** A spec with a `PRs: one` line, or one that
  `SPEC_PR: auto` sizes as small enough, gets `<!-- spec-pr:one -->` in
  every issue. A session that picks one claims every open issue of the
  spec, blocked or not, builds the tasks in order in one draft PR with
  checkpoint pushes and plan ticks, then marks it ready, runs the lenses
  once and turns on auto-merge. Its CI should skip draft PRs and run on
  `ready_for_review`.

Each task keeps its own issue, and the PR body has a `Closes #N` line and
a `task-issue` marker for every one. The work-loop skill's
[Sets](skill/work-loop/SKILL.md#sets) and
[One PR per spec](skill/work-loop/SKILL.md#one-pr-per-spec) sections have
the full rules.

## No-issue fixes

A small fix goes straight to a PR with no task issue. The ruleset's gate,
CI and the `lens/*` and `spec/graph` statuses, never needs an issue.
Every spec task always keeps its issue.

```sh
gh pr list --repo mtdowling/avoozl --json number,body \
  --jq '.[] | select(.body | contains("<!-- no-issue-fix -->")) | .number'
```

- **The bar.** Every changed file is in one area, the change has only
  two-way doors, no spec task covers it and the PR has at most 200
  changed lines. Anything else gets an issue.
- **The claim.** A session creates a `fix/<slug>` branch through the API,
  as it creates a `task/<n>` claim, so a second session with the same
  fix gets a 422 and picks again.
- **The body.** It starts with a `No issue:` line that says why the fix
  meets the bar, then has the plan checklist, a `## Doors` section and
  the `<!-- no-issue-fix -->` marker. It has no `Closes #` line and no
  `task-issue` marker.
- **Review and merge.** The lenses read the fix's acceptance from its
  plan, and the code lens fails a fix that misses the bar. It merges
  through the ruleset like a task PR.
- **Resume and takeover.** A session resumes its own fix PR before it
  picks an issue, and a stale one is taken over like a stale task PR.
- **Growth.** A fix that grows past the bar gets an issue and a
  `task/<n>` claim, and its PR body names the issue.

[skill/rules.md](skill/rules.md#no-issue-fixes) has the bar, and the
work-loop skill's
[No-issue fixes](skill/work-loop/SKILL.md#no-issue-fixes) section has the
full rules.

## Destinations

A spec may send its task PRs to another repository, its destination,
while its issues stay in the repository that holds the spec, the
tracker. An SDK rewrite uses one when its specs are private but its code
is public.

```markdown
---
repo: example/widget-sdk
share: true
---
```

- **The keys.** `repo: OWNER/NAME` names the destination, and its PRs
  target the destination's default branch. `share: true` lets the
  destination see task text; any other value, or no key, keeps it in
  the tracker. A spec without `repo` keeps its PRs in the tracker.
- **The claim.** A session claims a destination task with a create-only
  branch `task/OWNER/TRACKER/N` in the destination, where
  `OWNER/TRACKER` is the tracker and `N` the issue. The PR opens there
  with a `<!-- task-issue: OWNER/TRACKER#N -->` marker and no `Closes #`
  line, and a session closes the tracker issue once it merges.
- **The gate.** The destination's own ruleset, CI and `lens/*` statuses
  gate its PRs. Run the [repo-setup](skill/repo-setup/SKILL.md) skill on
  each destination, as on any repository. The lenses run in the
  destination and read the task issue and spec from the tracker.
- **Sharing.** Without `share: true`, nothing a session writes in the
  destination quotes the task: the PR's title is
  `Task OWNER/TRACKER#N`, the plan's steps are `Acceptance K`, commits
  and comments name the task only by that reference, and a lens lists
  its lines by number only.
- **Spec PRs.** A leaf with a `Writes spec:` bullet always opens its PR
  in the tracker, since specs live there.

The work-loop skill's
[Destinations](skill/work-loop/SKILL.md#destinations) section has the
full rules.

## Spec formats

The spec-to-issues skill reads one format, list form. A spec is one file
at `specs/todo/<category>/<name>.md`, and moves to
`specs/done/<category>/<name>.md` once every task has landed. A spec
under `specs/done/` makes no issues and no graph.

### List form

The file's `## Tasks` section is a list of nested checkbox items, each
starting with a backtick slug. The slug is the task ID, which never
changes, so a re-sync can match issues to tasks. Each leaf item becomes
one issue titled `[name] Title`, with the spec's name, and its plain
bullets are its acceptance. The spec's task issues are the sub-issues of
one parent issue, `Spec name`, so no label names the spec. The file may
also have front matter and `## Requirements` and `## Design` sections. A
leaf title may cite requirements, such as `(R2)`, and the design lens
checks that every requirement has a task.

```markdown
## Tasks

- [ ] `union-design` Define how the SDK represents an unknown variant
  - The design gives the generated type and an example decoded value.
- [ ] `union-build` Implement the design and fixtures (**PARALLEL**)
  - [ ] `union-generator` Generate the union type
    - The generated decoder keeps an unknown variant's name and value.
  - [ ] `union-fixtures` Add compatibility fixtures
    - The fixtures hold one known variant and one unknown variant.
```

Nesting is the only order. Items in a list run one after another, and
the children of a group that ends in `(**PARALLEL**)` run at once. A
`(**MANUAL**)` leaf becomes an issue with the `needs-human` label, which a
person does and closes. See the
[list form example](skill/spec-to-issues/examples/list.md).

### Projection

A spec that merged before it had a graph gets one through a
projection PR, which adds `projected: true` to the spec's front matter
and may revise the tasks to fix what the design lens finds. Its graph then skips each task whose box is ticked or whose old PR
on an `avoozl/SPEC/ID` branch merged. A task whose old PR is still open
gets a held issue with an `old-pr` marker: the work loop doesn't claim it,
closes it when that PR merges and frees it when the PR closes unmerged.
The spec-to-issues skill's
[Project a merged spec](skill/spec-to-issues/SKILL.md#project-a-merged-spec)
section has the full rules.

### Child specs

A leaf may write another spec with a ``- Writes spec: `PATH` `` bullet,
and a later leaf may wait for every task of a spec with a
``- Depends on spec: `NAME` `` bullet. Neither bullet is an acceptance
line.

```markdown
- [ ] `segment-design` Write the segment design spec
  - Writes spec: `specs/todo/rewrite/segment.md`
  - The spec has `## Requirements`, `## Design` and `## Tasks`.
- [ ] `segment-check` Check the landed segment
  - Depends on spec: `segment`
  - `docs/validation/segment.md` records each check and its result.
```

The writing task's issue gets a `writes-spec` marker, and stays open
after its PR merges until a work-loop session makes the child spec's
issues. The waiting task's issue gets a `needs-spec` marker and is
blocked by the child spec's last tasks. A spec with a `Writes spec:` leaf
always lands in split PRs. The spec-to-issues skill's
[Child specs](skill/spec-to-issues/SKILL.md#child-specs) section has the
full rules.

### One-way doors

A `- Door: one-way: <why>` bullet under a leaf marks a task that adds,
changes or removes a public surface, such as a CLI flag, an export or a config key. Its issue
gets the `one-way-door` label. [skill/doors.md](skill/doors.md) has the
rules.

## Labels and markers

Labels say what a session may do with an issue, and HTML comment markers
tie issues, PRs and reviews together.

| Label | Meaning |
|---|---|
| `task` | A task issue the work loop may take. |
| `one-way-door` | The task changes a public surface. |
| `hold` | Sessions push nothing for the issue until a person removes it. |
| `needs-human` | A person must decide before work goes on. |
| `stale` | Its claim's PR had no push or plan tick for `STALE_HOURS`, so another session may take it over. Fresh counts from the newer of the PR head's commit date and the PR's `updatedAt`. A PR in a merge queue is never stale. |

| Marker | Where | Meaning |
|---|---|---|
| `<!-- spec:PATH task:ID -->` | issue body | the task the issue holds |
| `<!-- order:N -->` | issue body | its place in the spec's file order |
| `<!-- spec-parent:NAME -->` | issue body | the parent issue of spec `NAME`, whose sub-issues are its tasks |
| `<!-- task-issue: N -->` | PR body | an issue the PR works; a set's PR has one per member |
| `<!-- task-issue: OWNER/TRACKER#N -->` | destination PR body | a tracker issue the PR works, as [Destinations](#destinations) says |
| `<!-- claimed-by: SESSION -->` | PR body | the session holding the claim |
| `<!-- lens:NAME head:SHA verdict:V -->` | review | a lens result |
| `<!-- old-pr: N -->` | issue body | an old PR `N` works the task, so no session claims it while `N` is open |
| `<!-- repo: OWNER/NAME -->` | issue body | the task's PR opens in that [destination](#destinations) |
| `<!-- writes-spec: PATH -->` | issue body | the task's PR adds the [child spec](#child-specs) `PATH` |
| `<!-- needs-spec: NAME -->` | issue body | the task waits on every task of spec `NAME` |
| `<!-- no-issue-fix -->` | PR body | a [no-issue fix](#no-issue-fixes) PR, claimed by its `fix/<slug>` branch |
| `<!-- spec-to-issues graph -->` | spec PR comment | the reviewed issue graph |
| `<!-- minimal-agent -->` | any | written by a session or a lens |

A comment on a task issue without `<!-- minimal-agent -->` is a person
steering the task. The work-loop skill follows it and replies.

A stacked PR's body also has a plain `Stacked on #N` line, which names its
lower PR. See [Stacked PRs](#stacked-prs).

## The ruleset

A repository ruleset on `main` blocks every merge until these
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

The branch doesn't need to be up to date with `main`, so a PR that
is only behind still merges. Auto-merge lands each PR once its statuses
pass.

```sh
gh api repos/mtdowling/avoozl/rulesets --jq '.[] | [.id, .name] | @tsv'
```

## Lens addenda

A repository adds its own review rules to a lens with an addendum file.
The lens reads it at the PR's base branch and applies its rules after its
brief's.

```sh
git show origin/main:.github/lenses/code.md
```

Each lens has one path: `.github/lenses/design.md`,
`.github/lenses/code.md` and `.github/lenses/doors.md`. A missing file
means no addendum, and a file for any other name changes nothing. An
addendum is a plain prompt file, written like a brief, and may name files
the lens should read:

```markdown
# Code lens addendum

- Read `docs/architecture.md`. Fail a change that calls the transport
  layer from a generated client.
- Fail a change that removes a public type without a deprecation first.
```

The [lens-review](skill/lens-review/SKILL.md) skill reads the addendum and
every file it names at `BASE` with `git show`, never at the PR's head, so
a PR can't change the rules that review it. A change to an addendum
reaches a PR only once it merges into `BASE`. An addendum only adds rules:
when one conflicts with the brief, the brief wins and the lens lists the
conflict under **Minor**. The review names the addendum it applied on one
line:

```markdown
Addendum: `.github/lenses/code.md` at 0123456789abcdef0123456789abcdef01234567
```

## Settings

Every repository setting lives in one place, the `## Avoozl settings`
section of the repository's `AGENTS.md`. A missing key or section takes
the default, and a value in a session's seed wins over the file.

```markdown
## Avoozl settings

- `STALE_HOURS`: 6
- `CHUNK_MAX`: 8
- `LENS_CHECKS`: run
- `SMALL_PR_LINES`: 100
- `SPEC_PR`: auto
- `BOARD`: off
```

| Key | Default | Meaning |
|---|---|---|
| `STALE_HOURS` | `6` | Hours without a push or a plan tick after which a claim is stale. |
| `CHUNK_MAX` | `8` | The cap on a set: the most issues one PR holds. |
| `LENS_CHECKS` | `run` | `run` makes a lens run the checks AGENTS.md names. `ci` makes it read the head's CI results instead. |
| `SMALL_PR_LINES` | `100` | The small-PR floor: a PR under this many changed lines takes in another ready sibling before it is marked ready. |
| `SPEC_PR` | `auto` | Without a `PRs:` line in the spec, `auto` lands a spec of at most `CHUNK_MAX` issues as one PR and a larger one split. `off` always splits. |
| `BOARD` | `off` | `off` shows no project board. `new` makes repo-setup create a board and write its `OWNER/NUMBER` here. `OWNER/NUMBER` names a board whose lanes GitHub's built-in project workflows and the work loop keep current, as [the board](skill/repo-setup/SKILL.md#the-board) says. |

The repo-setup skill adds the section when it is missing.
