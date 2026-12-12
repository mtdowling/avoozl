# Avoozl

Avoozl turns a reviewed spec into draft PRs that agent sessions build and
land on their own, one PR per phase. The spec on the default branch is
the plan, and a ruleset blocks each merge until CI and fresh reviews
pass. There is no Avoozl code: four agent skills do the work, under the
shared [session rules](skill/rules.md).

```sh
gh pr list --repo mtdowling/avoozl --draft --json number,title,headRefName
```

1) A person opens a spec PR, and its review lints the spec.
2) A person merges it, and the session that merged it claims the spec's
   first phase, which opens its draft PR.
3) The [work-loop](skill/work-loop/SKILL.md) session that holds the
   claim builds the phase's tasks with helpers, and fresh
   [lens-review](skill/lens-review/SKILL.md) rounds pass it locally.
4) The session pushes that commit and marks the PR ready, GitHub Actions
   runs CI, and the session posts the `review` status once CI passes.
5) GitHub auto-merges the PR once [the ruleset](#the-ruleset) passes, and
   the session claims the next phase.
6) After the last phase, one fresh reviewer reads the spec's whole work.

- **The spec is the plan.** Its task list is the plan, its phases say
  what each PR lands, and a tick records each landed task. No issue,
  label or project holds task state.
- **The PR is the tracker.** Each phase gets one draft PR on a
  create-only `phase/SPEC/PHASE` branch. Its body is the phase's
  checklist, the branch is the claim, and `hold` on the PR stops the
  work.
- **Helpers build, one integrator lands.** The session that holds a
  phase hands its ready tasks to fresh helpers, each in its own
  worktree, and merges their commits. Each task is one commit that ticks
  its own line in the spec.
- **Local review rounds in a fresh context.** Before a push to a ready
  PR, the author runs the checks it can run locally, then a fresh
  subagent that never saw the work reviews the local diff. A `high`
  [risk tier](skill/lens-review/SKILL.md#risk-tier) PR, such as a spec,
  a one-way door, a CI or security change or a diff over 200 lines,
  gets each lens in its own subagent. A `low` PR gets one combined lens.
  After a pass and green CI, the author posts the `review` status on
  that SHA and one comment that lists each round.

A small fix with no spec goes straight to a
[small PR](skill/rules.md#small-prs). The
[repo-setup](skill/repo-setup/SKILL.md) skill readies a repository for
all of this once.

## Skills

| Skill | Path | Purpose |
|---|---|---|
| [work-loop](skill/work-loop/SKILL.md) | `skill/work-loop/` | Claim, build and land phase PRs, unattended. |
| [spec-to-prs](skill/spec-to-prs/SKILL.md) | `skill/spec-to-prs/` | Lint a spec, then open its first phase PR. |
| [lens-review](skill/lens-review/SKILL.md) | `skill/lens-review/` | Review one local round, one pushed PR or one finished spec, by risk tier. |
| [repo-setup](skill/repo-setup/SKILL.md) | `skill/repo-setup/` | Plan and apply the label, workflows and ruleset a repository needs. |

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
  short_description: "Claim, build and land phase PRs unattended"
  default_prompt: "Use $work-loop to work this repository's specs until every phase has landed."
```

Each harness looks for skill folders directly inside its skills folder, so
never link `skill/` one level down, such as `.claude/skills/avoozl`. The
skills read `rules.md` and `scripts` from beside their own folders, so
they go in the same folder. Set `AVOOZL` to the absolute path of an
Avoozl clone and run the commands from the project that gets the skills.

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
for f in work-loop spec-to-prs lens-review repo-setup rules.md scripts; do
  ln -s "$AVOOZL/skill/$f" "$SKILLS/$f"
done
```

The repo-setup folder also holds `lens-gate.yml`, the workflow it copies
into a repository with a merge queue, so install that folder whole.

Start the work-loop skill: include `$work-loop` in a Codex prompt, type
`/work-loop` in Claude Code, or name the `work-loop` skill in Kiro.

Claude Code adds a `Co-Authored-By` trailer to its commits by default.
To follow the [repository's no-attribution rule](AGENTS.md), add this to
your Claude Code settings:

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
one-way write unless its caller says the owner approved setup. A second
run on a repository it set up plans nothing.

## Phase PRs

A phase PR builds one phase of one spec. The work loop's
[Claim](skill/work-loop/SKILL.md#claim) section opens it with the
`claim` script.

| Part | Value |
|---|---|
| Branch | `phase/SPEC/PHASE`, created create-only through the API |
| Claim | the branch's newest `Claim SPEC/PHASE for SESSION` commit names the holder |
| Title | `Build SPEC`, or `Build SPEC: TITLE` for a named phase |
| Body | the `Spec:` line, the `## Tasks` checklist, the spec's Mermaid diagram and the marker |

- **The claim.** Only one session can create the branch, so a second
  one gets `taken`. A claim goes stale after 12 hours with no push, body
  edit or comment, and another session may then take it over with one
  more `Claim` commit, which only one session can add.
- **Steering.** A comment on the PR without the `<!-- minimal-agent -->`
  marker is a person steering the phase. The session follows it and
  replies.
- **Hold.** `hold` on the PR, with a stop comment, stops every push. A
  person removes it to let the work go on.
- **Landing.** Local review rounds, then ready, then CI on every
  required system, then the `review` status on the exact head, then a
  squash merge.

A phase PR changes its spec only by ticking boxes, and the last phase
also moves the spec to `specs/done/`. Any other spec change goes through
a `spec-SPEC` small PR.

## Gate PRs only

Between phase PRs a repository may work fully locally: helpers in local
worktrees and a commit hook, such as `git config core.hooksPath
.githooks`, that runs the checks on each commit. CI that skips drafts, as repo-setup's
[CI rules](skill/repo-setup/SKILL.md#plan) say, runs when a PR is
marked ready and on each push after.

## Spec-end review

When a spec's last phase lands, one fresh reviewer reads every phase's
squash commit as one change, looking for drift between phases, a
requirement half met across them, or a join no test covers. Its findings
become small PRs or a small fix spec. It never blocks a merge.

## Private builds

To keep agent work out of a public repository, build in a private one
and publish the result. No skill does this for you.

```sh
git remote add public https://github.com/example/widget-sdk.git
```

1. Run Avoozl in a private working repository that mirrors the public
   one. Specs, phase PRs and reviews all stay there.
2. To publish, copy the working repository's base branch to a branch in
   the public repository, leaving out the paths only Avoozl needs, such
   as `specs/` and `.github/review.md`, and open one ordinary PR there.
3. The public repository runs its own CI on that PR, and a person
   merges it. One publish may hold many phases.
4. Merge a change that landed in the public repository from anyone else
   back into the working repository before the next publish.

This costs CI minutes in a private repository, an exclude list to keep
current, and a public history with no PR per phase.

## Spec formats

A spec is one list form file at `specs/todo/<category>/<name>.md`, and
moves to `specs/done/<category>/<name>.md` in its last phase's PR. A
spec PR may also add the companion files its spec names by path, and
the review checks them together. Repository-wide review rules and CI
land through the repo-setup skill, never in a spec PR.

The file's `## Tasks` section is a list of nested checkbox items, each
starting with a backtick slug, the task ID, which never changes. Each
leaf is one task, and its plain bullets are its acceptance. A leaf
title may cite requirements, such as `(R2)`, and the review checks that
every requirement has a task.

```markdown
## Tasks

- [ ] `union-design` Define how the SDK represents an unknown variant (**PHASE**)
  - The design gives the generated type and an example decoded value.
- [ ] `union-build` Implement the design and fixtures (**PARALLEL**) (**PHASE**)
  - [ ] `union-generator` Generate the union type
    - The generated decoder keeps an unknown variant's name and value.
  - [ ] `union-fixtures` Add compatibility fixtures
    - The fixtures hold one known variant and one unknown variant.
```

Nesting is the only order. Items in a list run one after another, and
the children of a `(**PARALLEL**)` group run at once. A top-level item
that ends in `(**PHASE**)` is a phase, which one PR lands; every
top-level item is a phase, or none is and the spec is one phase, `all`.
A `(**MANUAL**)` leaf is a task a person does. A leaf may write a child
spec with a ``- Writes spec: `PATH` `` bullet, and wait for every task
of another spec with a ``- Depends on spec: `NAME` `` bullet. A
`- Door: one-way: <why>` bullet marks a task that changes a public
surface, as [One-way doors](skill/rules.md#one-way-doors) says. The
`graph` script lints the spec, and `graph --write` keeps the spec's
Mermaid task graph block, which the spec PR body shows too. The
[spec-to-prs](skill/spec-to-prs/SKILL.md) skill has the full rules.

## The ruleset

A repository ruleset on `main` blocks every merge until these statuses
pass on the PR's head. It also requires a PR, allows only squash merges
and refuses force pushes and deletion. Each squash commit holds the PR's
title and number and nothing else.

| Status | Posted by |
|---|---|
| `test (ubuntu-latest)`, `test (macos-latest)`, `test (windows-latest)` | the `Test Avoozl` workflow |
| `review` | the author, from the last [local round](skill/lens-review/SKILL.md#post-a-local-pass) on that head once CI passes, or a pushed PR [lens-review](skill/lens-review/SKILL.md) |

Everyone with write access is trusted, so the ruleset checks which
statuses passed, not who posted them. Statuses belong to one commit: a
new push needs new local rounds and a new post. The branch doesn't need
to be up to date with `main`.

```sh
gh api repos/mtdowling/avoozl/rulesets --jq '.[] | [.id, .name] | @tsv'
```

## Review addendum

A repository adds its own review rules with one addendum file,
`.github/review.md`, a plain prompt file that may name files the review
should read:

```markdown
# Review addendum

- Read `docs/architecture.md`. Fail a change that calls the transport
  layer from a generated client.
- Review a change to `bootstrap/seed.lock` as high risk.
```

The [lens-review](skill/lens-review/SKILL.md) skill reads it and every
file it names at the PR's base with `git show`, never at its head, so a
PR can't change the rules that review it. An addendum only adds rules:
when one conflicts with the brief, the brief wins.

## Fixed values

Avoozl has no settings. A claim goes stale after 12 hours, a small PR is
at most 200 lines, the author runs every required check before each
local review round, and every post starts with `(from bot)`.
[skill/rules.md](skill/rules.md#fixed-values) states each value once.
