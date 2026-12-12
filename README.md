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
2) [spec-to-issues](skill/spec-to-issues/SKILL.md) posts the graph comments.
3) A person merges the spec PR, and spec-to-issues opens the task issues.
4) A [work-loop](skill/work-loop/SKILL.md) session claims a `task/<n>` branch.
5) The work-loop session builds the task in its draft PR, and fresh
   [lens-review](skill/lens-review/SKILL.md) rounds pass it locally.
6) The session pushes that commit, GitHub Actions runs CI, and the
   session posts the `review` status once CI passes.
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
   and turns on auto-merge. While that PR waits, the session may build a
   [second](skill/work-loop/SKILL.md#two-prs). A large task's parts that
   write separate files may go to fresh
   [helpers](skill/work-loop/SKILL.md#helpers) at once. A task may start
   on its blocker's open PR, as [Stacked PRs](#stacked-prs) says. Start one
   session per ready issue, as the work-loop skill's
   [intro](skill/work-loop/SKILL.md#work-task-issues-in-a-loop) says.
3. **Local review rounds in a fresh context.** Before any push, the
   author runs the checks it can run locally, then a fresh subagent
   that never saw the work runs the
   [lens-review](skill/lens-review/SKILL.md) skill on the local diff
   and posts nothing. It first picks a
   [risk tier](skill/lens-review/SKILL.md#risk-tier). A `high` PR, such
   as a spec, a one-way door, a CI, release or security change or a big
   diff, gets each [lens](skill/lens-review/SKILL.md#lenses) in its own
   subagent at once. A `low` PR, such as tests, docs or code inside an
   approved design, gets one combined lens. It checks a spec and its
   issue graph, tries to break code, and
   holds back public surface no spec named, by the
   [One-way doors](skill/rules.md#one-way-doors) rules. On a fail the
   author fixes every case of each finding and a new fresh reviewer
   reviews again, as the work loop's
   [Review](skill/work-loop/SKILL.md#review) section says. After a pass
   the author pushes that commit. Once CI passes on it, the author
   posts the `review` status on that SHA and one comment that lists
   each round, its findings and its fix. A CI failure is one more
   round. A PR no author runs local rounds on, such as a person's, gets
   a pushed PR review, which posts the `review` status and on a fail one
   COMMENT review with a line comment on each finding's line. A
   repository may add rules, as [Review addendum](#review-addendum)
   says. When a spec's last task lands, one more fresh reviewer reads
   the spec's whole
   [merged change](skill/lens-review/SKILL.md#review-a-finished-spec).
   It blocks no merge, and each finding becomes a no-issue fix, an
   issue or a spec.
4. **The ruleset blocks merges.** [The ruleset](#the-ruleset) on
   `main` requires CI on three systems and the `review` status.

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
| [lens-review](skill/lens-review/SKILL.md) | `skill/lens-review/` | Review one local round, one pushed PR or one finished spec, for its spec, code and one-way doors, by risk tier. |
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
skills read the shared file `rules.md` from beside their own folders, so
it goes in the same folder. Set `AVOOZL` to the absolute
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
for f in work-loop spec-to-issues lens-review issue-writer repo-setup rules.md; do
  ln -s "$AVOOZL/skill/$f" "$SKILLS/$f"
done
```

The repo-setup folder also holds the two workflow files it writes into a
repository, so install that folder whole. `minimal.yml` is a short caller
that runs Avoozl's own `.github/workflows/minimal.yml` at a release tag,
and `lens-gate.yml` is copied as it is.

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

A task whose only open blocker has a green, review-passing PR may start on
top of that PR, one level deep. Its PR is the upper PR of a stack.

- Its base is the lower PR's `task/<n>` branch, so its diff holds only its
  own change, and its body says `Stacked on #N`.
- When the lower PR merges, GitHub retargets the upper PR to `main`.
  The session merges `main` into it, runs the review rounds again and
  turns on auto-merge. Until then it never merges: no ruleset guards a
  `task/<n>` branch.
- While the lower PR is open, a session updates the upper PR by merging
  the lower branch into it. Sessions never rebase or force push.

The work-loop skill's [stacks.md](skill/work-loop/stacks.md) has the
full rules.

## Check the spec before you start it

A session checks a task's spec before it claims the task. Before the
first task of a spec, it reads the whole spec against the default branch
and every spec that landed since, and checks each task is still needed,
fits what landed, can still meet its acceptance and doesn't clash with
another open spec. Before a later task, it checks only that task.

- A wording or task fix that keeps the spec's goal goes in a spec PR,
  then spec-to-issues re-syncs the issues and work goes on.
- A task to delete or split, or a change to the spec's goal or design,
  puts `hold` on the spec's parent issue with a stop comment that names
  the problem and the fix, and no task of the spec starts until a person
  removes it.

The work-loop skill's
[Check the spec](skill/work-loop/SKILL.md#check-the-spec) section has the
full rules.

## Sets and one PR per spec

Small parallel siblings would each pay a full CI run and review, so a
session builds several issues in one PR.

- **Sets.** After it claims its pick, a session takes in the other ready
  issues of the same spec and group, up to `CHUNK_MAX` issues, the cap on
  a set, each by a create-only `task/<m>` ref. With room left, it also
  takes in a chain: a task of that group blocked only by members of the
  set, built after them in the same PR. A group is a leaf's parent
  item, or the spec's top level for a top-level leaf. A PR under
  `SMALL_PR_LINES` changed lines takes in another ready sibling or
  chain member before it is marked ready.
- **One PR per spec.** A spec with a `PRs: one` line, or one that
  `SPEC_PR: auto` sizes as small enough, gets `<!-- spec-pr:one -->` in
  every issue. A session that picks one claims every open issue of the
  spec, blocked or not, builds the tasks in order in one draft PR with
  checkpoint pushes and plan ticks, then runs the review rounds on the
  last head, marks it ready and turns on auto-merge. Its CI should skip
  draft PRs and run on `ready_for_review`.

Each task keeps its own issue. The PR body has a `task-issue` marker for
every one, and a `Closes #N` line for each one except a writing task.
The work-loop skill's
[Sets](skill/work-loop/SKILL.md#sets) section and
[One PR per spec](skill/work-loop/one-pr-per-spec.md) file have the full
rules.

## No-issue fixes

A small fix goes straight to a PR with no task issue. The ruleset gates it with
CI and the `review` status, and neither needs an issue. Every spec task always
keeps its issue.

```sh
gh pr list --repo mtdowling/avoozl --json number,headRefName \
  --jq '.[] | select(.headRefName | startswith("fix/")) | .number'
```

A PR whose head branch starts with `fix/` is a no-issue fix, a
person's too, so name a branch otherwise when it isn't one.

- **The bar.** The fix meets the four-part bar in
  [skill/rules.md](skill/rules.md#no-issue-fixes). Anything else gets an
  issue.
- **The claim.** A session creates a `fix/<slug>` branch through the API,
  as it creates a `task/<n>` claim, so a second session with the same
  fix gets a 422 and picks again.
- **The body.** It follows the
  [no-issue PR body](skill/rules.md#no-issue-pr-body) template.
- **Review and merge.** The review reads the fix's acceptance from its
  plan, and fails a fix that misses the bar. It merges
  through the ruleset like a task PR.
- **Resume and takeover.** A session resumes its own fix PR before it
  picks an issue, and a stale one with a `claimed-by` marker is taken
  over like a stale task PR.
- **Growth.** A fix that grows past the bar is closed and refiled as
  an issue, which the session then claims like any other.

The work-loop skill's
[no-issue-fixes.md](skill/work-loop/no-issue-fixes.md) has the full
rules.

## Run section

Every PR a work-loop session opens records what the work cost, in a
`## Run` section of its body:

```markdown
## Run

- Session: loop-a
- Turns: 14
- Time: 2h 10m
- Review rounds: 2
- Tokens: 1.2M (in 2k, cache write 180k, cache read 1.0M, out 21k; claude-code)
- Subagent tokens: 340k (in 1k, cache write 60k, cache read 270k, out 9k; 2 subagents)
```

A session writes it when it edits the body for another reason, and when
it marks the PR ready, sees it merged or stops. The session prints the
token lines with the internal `tokens` script, which reads the harness's
own session log. Claude Code and Codex log tokens. A Kiro session logs
only credits, so its line reads `- Tokens: unknown (kiro), 20.8 credits`,
and `kiro-crew` in a Kiro Crew session. With no count the line reads
`- Tokens: unknown (HARNESS)`: it is never an estimate and never left
out. Sessions keep no log file. The work-loop skill's [Run](skill/work-loop/SKILL.md#run) section has the rules.

## Private builds

To keep agent work out of a public repository, build in a private one
and publish the result. No skill does this for you: it is a way to set
the repositories up.

```sh
git remote add public https://github.com/example/widget-sdk.git
```

1. Run Avoozl in a private working repository that mirrors the public
   one. Specs, issues, task PRs and reviews all stay there.
2. To publish, copy the working repository's base branch to a branch in
   the public repository, leaving out the paths only Avoozl needs, such
   as `specs/`, `.github/review.md` and the `Minimal` workflow, and open
   one ordinary PR there.
3. The public repository runs its own CI on that PR, and a person
   merges it. One publish may hold many tasks.
4. Merge a change that landed in the public repository from anyone else
   back into the working repository before the next publish.

This costs three things: CI minutes in a private repository, an exclude
list to keep current, and a public history with no PR per task.

## Spec formats

The spec-to-issues skill reads one format, list form. A spec is one file
at `specs/todo/<category>/<name>.md`, and moves to
`specs/done/<category>/<name>.md` once every task has landed. A spec
under `specs/done/` makes no issues and no graph.

A spec PR may also add the companion files its spec names by path, such
as its assignment or a breaking-change report, and the review checks
them in the same PR. Repository-wide review rules and CI land through
the repo-setup skill before the first epic, never in a spec PR.

Each spec gets a graph section with a Mermaid diagram, the one-way door
list when it has one, and a slim JSON of each issue's `id`, `title`, `depends_on`, `door`
and `group`, folded under `Issue graph JSON`. The sections pack into as
few `<!-- spec-to-issues graph -->` comments as fit under 60,000
characters each. After the merge, the spec-to-issues skill finds a
spec's JSON by its `path`, parses the spec at the blob it records,
checks it against that JSON and writes each issue body, acceptance
included, from the spec. A loop that pushes to an open spec PR edits
the same comments.

### List form

The file's `## Tasks` section is a list of nested checkbox items, each starting
with a backtick slug. The slug is the task ID, which never changes, so a re-sync
can match issues to tasks. Each leaf item becomes one issue titled
`[name] Title`, with the spec's name, and its plain bullets are its acceptance.
A ticked leaf, or a leaf under a ticked group, makes no issue, since its work
already landed. The spec's task issues are the sub-issues of one parent issue,
`Spec name`, so no label names the spec. The file may also have front matter and
`## Requirements` and `## Design` sections. A leaf title may cite requirements,
such as `(R2)`, and the review checks that every requirement has a task.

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
`(**MANUAL**)` leaf becomes an issue with the `hold` label, which a
person does and closes. See the
[list form example](skill/spec-to-issues/examples/list.md).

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
changes or removes a public surface, such as a CLI flag, an export or a
config key. Its issue's `Door:` line names it, and the graph section
lists it. A task that opens none says nothing about doors. The [One-way doors](skill/rules.md#one-way-doors) section of
`skill/rules.md` has the rules.

## Labels and markers

Two labels say what a session may do with an issue, and HTML comment
markers tie issues, PRs and reviews together.

| Label | Meaning |
|---|---|
| `task` | A task issue the work loop may take. |
| `hold` | Don't work this. Sessions claim nothing and push nothing for it until a person removes it, and its stop comment says why. |

A claim is stale when its PR had no push or plan tick for
`STALE_HOURS`, and another session may then take it over. Each session
works that out from the PR's times, so no label marks it.

The marker table, with the rule to copy each marker exactly, is in
[skill/rules.md](skill/rules.md#markers). A comment on a task issue
without `<!-- minimal-agent -->` is a person steering the task. The
work-loop skill follows it and replies.

## Bot tag

Sessions post on GitHub as whatever login `gh` is signed in as, often a
person's own. So every comment, issue body, PR body, review body and stop
comment a skill writes starts with the `BOT_TAG` setting's value as its
own plain first line, `(from bot)` by default:

```markdown
(from bot)

Landed in #42.
<!-- minimal-agent -->
```

Set `BOT_TAG` to other text to change the tag, or to `off` to drop it.
Sessions still find posts by their markers, not by the tag. Commits and
commit messages get no tag and no attribution. The exact rule is in
[skill/rules.md](skill/rules.md#tag-every-post).

## The ruleset

A repository ruleset on `main` blocks every merge until these
statuses pass on the PR's head. It also requires a PR, allows only squash
merges and refuses force pushes and deletion. Each squash commit holds
the PR's title and number and nothing else: no commit list and no
attribution.

| Status | Posted by |
|---|---|
| `test (ubuntu-latest)`, `test (macos-latest)`, `test (windows-latest)` | the `Test Avoozl` workflow |
| `review` | the author, from the last [local round](skill/lens-review/SKILL.md#post-a-local-pass) on that head once CI passes, or a pushed PR [lens-review](skill/lens-review/SKILL.md); on a spec PR the review also checks that each spec's graph section matches the head |

Everyone with write access is trusted, so the ruleset checks which
statuses passed, not who posted them. Statuses belong to one commit: a
new push needs new local rounds and a new post. The `Minimal` workflow
(`.github/workflows/minimal.yml`) posts no status: it closes each task
issue a merged PR names. Other repositories call it through
`workflow_call` at a release tag, with the short caller that
[repo-setup](skill/repo-setup/SKILL.md) installs.

The branch doesn't need to be up to date with `main`, so a PR that
is only behind still merges. Auto-merge lands each PR once its statuses
pass.

```sh
gh api repos/mtdowling/avoozl/rulesets --jq '.[] | [.id, .name] | @tsv'
```

## Review addendum

A repository adds its own review rules with one addendum file,
`.github/review.md`. The review reads it at the PR's base branch and
applies its rules after its brief's.

```sh
git show origin/main:.github/review.md
```

A missing file means no addendum. An addendum is a plain prompt file,
written like a brief, and may name files the review should read:

```markdown
# Review addendum

- Read `docs/architecture.md`. Fail a change that calls the transport
  layer from a generated client.
- Fail a change that removes a public type without a deprecation first.
- Review a change to `bootstrap/seed.lock` as high risk.
```

A rule that names a change as high risk adds to the
[risk tier](skill/lens-review/SKILL.md#risk-tier) rules.

The [lens-review](skill/lens-review/SKILL.md) skill reads the addendum and
every file it names at `BASE` with `git show`, never at the PR's head, so
a PR can't change the rules that review it. A change to the addendum
reaches a PR only once it merges into `BASE`. An addendum only adds rules:
when one conflicts with the brief, the brief wins and the review lists
the conflict under **Minor**. A failing review names the addendum it
applied on one line:

```markdown
Addendum: `.github/review.md` at 0123456789abcdef0123456789abcdef01234567
```

## Settings

Every repository setting lives in one place, the `## Avoozl settings`
section of the repository's `AGENTS.md`:

```markdown
## Avoozl settings

- `STALE_HOURS`: 6
- `CHUNK_MAX`: 8
- `LENS_CHECKS`: run
- `SMALL_PR_LINES`: 200
- `SPEC_PR`: auto
- `BOT_TAG`: (from bot)
```

[skill/rules.md](skill/rules.md#settings) has the table of keys, their
defaults, what each means and which skill reads it.

The repo-setup skill adds the section when it is missing.
