# Avoozl

Avoozl turns a reviewed spec into draft PRs that agent sessions build and
land on their own, one PR per phase. The spec on the default branch is
the plan. By default a ruleset requires CI and the `review` status.
There is no Avoozl code: four agent skills do the work, under the
shared [session rules](skill/rules.md).

```sh
gh pr list --repo mtdowling/avoozl --draft --json number,title,headRefName
```

1) A person opens a spec PR, and its review lints the spec.
2) A person merges it, and the session that merged it claims the spec's
   first phase, which opens its draft PR.
3) The [work-loop](skill/work-loop/SKILL.md) session that holds the
   claim builds the phase's tasks with helpers, gets an independent
   [lens review](skill/lens-review/SKILL.md) and verifies any repairs.
4) The session pushes that commit and marks the PR ready, GitHub Actions
   runs CI, and the session posts the `review` status once CI passes.
5) GitHub auto-merges the PR once [the ruleset](#the-ruleset) passes, and
   the session claims the next phase.
6) After the last phase of a multi-PR spec lands, one fresh reviewer
   reads the combined change. Its findings become small PRs or a small
   fix spec. [Finished-spec review](skill/lens-review/SKILL.md#review-a-finished-spec)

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
  its own line in the spec. A big phase stays one PR. A session may
  propose a split only past the
  [split bar](skill/rules.md#fixed-values), counting hand-written
  non-test lines, and a person approves any split.
- **One independent review by default.** Before a push to a ready
  PR, the agent that wrote the PR runs the local checks, then a fresh
  reviewer applies all [applicable lenses](skill/lens-review/SKILL.md#lenses)
  in one pass. The agent that wrote the PR resolves findings and verifies
  the repairs.
  A [second review](skill/work-loop/SKILL.md#when-to-run-a-second-review)
  is for a material change with a concrete new failure mode. It reads
  just the new diff. The work loop caps independent reviews at two per PR.
  The author records each completed review on the PR and posts `review`
  on the verified SHA after CI, with evidence for any repairs.

A small fix with no spec goes straight to a
[small PR](skill/rules.md#small-prs). The
[repo-setup](skill/repo-setup/SKILL.md) skill readies a repository for
all of this once.

## Waive reviews for a repository

The owner can waive all Avoozl reviews, including on new pushes and
resumed PRs. Put this setting in the default branch's `AGENTS.md` and
use [repo-setup](skill/repo-setup/SKILL.md#review-mode) to align the
GitHub ruleset.

```markdown
## Avoozl settings

- `REVIEW_MODE`: waived
```

CI, local validation, holds and manual decisions still apply. Avoozl
posts no review verdict. Set `REVIEW_MODE` to `required` or remove the
setting to restore the [default policy](skill/rules.md#review-mode).

## Local integration

GitHub handles validation and landing by default. To compare a local
validator with a hosted run or opt into local landing, follow the
[local integration instructions](skill/work-loop/local-integration.md).

## Skills

| Skill | Path | Purpose |
|---|---|---|
| [work-loop](skill/work-loop/SKILL.md) | `skill/work-loop/` | Claim, build and land phase PRs, unattended. |
| [spec-to-prs](skill/spec-to-prs/SKILL.md) | `skill/spec-to-prs/` | Lint a spec, then open its first phase PR. |
| [lens-review](skill/lens-review/SKILL.md) | `skill/lens-review/` | Review a local commit, a pushed PR or a finished spec. |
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
into a repository with a merge queue, and `spec-status.yml`, the
[status issue](#status-issue) workflow, so install that folder whole.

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
| Body | the `Spec:` line linking the spec file on the base branch, the `## Tasks` checklist, the spec's Mermaid diagram and the marker |

A comment on the PR without the `<!-- code-agent -->` marker is a
person steering the phase. The session follows it and replies.

## Gate PRs only

Between phase PRs a repository may work fully locally: helpers in local
worktrees and a commit hook, such as `git config core.hooksPath
.githooks`, that runs the checks on each commit. CI that skips drafts, as repo-setup's
[CI rules](skill/repo-setup/SKILL.md#plan) say, runs when a PR is
marked ready and on each push after.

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

Completed specs record the design when it landed. For current review
rules, read the [work loop](skill/work-loop/SKILL.md#review) and the
[review brief](skill/lens-review/brief.md).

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

Each leaf is one task, and its plain bullets are its acceptance. The
`graph` script lints the spec and prints its task graph, `graph --write`
keeps the spec's Mermaid task graph block, and the
[spec-to-prs](skill/spec-to-prs/SKILL.md) skill has the format's rules:
order, phases, manual tasks, child specs and one-way doors.

## The ruleset

A repository ruleset on `main` blocks every merge until these statuses
pass on the PR's head. It also requires a PR, allows only squash merges
and refuses force pushes and deletion. Each squash commit holds the PR's
title and number and nothing else.

| Status | Posted by |
|---|---|
| `test (ubuntu-latest)`, `test (macos-latest)`, `test (windows-latest)` | the `Test Avoozl` workflow |
| `review` | the author, from the [independent review and verification](skill/lens-review/SKILL.md#post-a-local-pass) on the final head once CI passes, a pushed PR [lens-review](skill/lens-review/SKILL.md), or the session on the owner's [chat waiver](skill/work-loop/SKILL.md#owner-waiver) |

Everyone with write access is trusted, so the ruleset checks which
statuses passed, not who posted them. Statuses belong to one commit. On
a new push, verify the new head and post its status. The branch doesn't
need to be up to date with `main`.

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
- For a change to `bootstrap/seed.lock`, require the command used to
  regenerate it in the PR body.
```

The [lens-review](skill/lens-review/SKILL.md) skill reads it and every
file it names at the PR's base with `git show`, never at its head, so a
PR can't change the rules that review it. An addendum only adds rules:
when one conflicts with the brief or the
[session rules](skill/rules.md), those win.

## Status issue

A repository may opt in to one issue that shows where its specs stand.
Run repo-setup with `STATUS` on, and the setup PR adds the
`Spec status` workflow, which keeps an issue titled
`Spec status tracking issue` pinned, locked and current.

```sh
gh run list --repo example/widget-sdk --workflow spec-status.yml --limit 1
```

The issue counts the landed phases across the open specs and lists what
needs a person: each PR with `hold` and the decision its stop comment
names, each spec the `graph` script refuses, and each stale claim branch
that names no phase. Then it lists every open spec with a progress bar,
split into the unlocked ones and the ones waiting on other specs. The
workflow rebuilds it after each merge, when a PR gains or loses `hold`,
and every hour. It reads only the specs and
PRs, and nothing reads the issue back, so a person comments on the phase
PRs instead. [The status issue](skill/rules.md#the-status-issue) in
rules.md has the details.

## Settings and fixed values

Avoozl's main setting is `STATUS`, off by default, which repo-setup
records as a workflow file. `PR_SCOPE` in `AGENTS.md` lets one PR build
several phases of a spec and carry related fixes; it defaults to one
phase per PR.
[skill/rules.md](skill/rules.md#settings) lists every setting, and
[Fixed values](skill/rules.md#fixed-values) states each fixed value once.
