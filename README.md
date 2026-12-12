# Avoozl

Avoozl turns a reviewed spec into draft PRs that agent sessions build and
land on their own, one PR per phase. The spec on the default branch is
the plan, and a ruleset blocks each merge until CI and fresh reviews
pass. There is no Avoozl code: four agent skills do the work, under the
shared [session rules](skill/rules.md).

```sh
gh pr list --repo mtdowling/avoozl --draft --json number,title,headRefName
```

1) A person opens a spec PR.
2) [spec-to-prs](skill/spec-to-prs/SKILL.md) lints the spec and posts its
   task graph on the PR.
3) A person merges the spec PR, and the session that merged it claims the
   spec's first phase, which opens its draft PR.
4) The [work-loop](skill/work-loop/SKILL.md) session that holds the claim
   builds the phase's tasks with helpers, and fresh
   [lens-review](skill/lens-review/SKILL.md) rounds pass it locally.
5) The session pushes that commit, marks the PR ready, GitHub Actions
   runs CI, and the session posts the `review` status once CI passes.
6) GitHub auto-merges the PR once [the ruleset](#the-ruleset) passes, and
   the session opens the next phase's PR.
7) After the last phase, one fresh reviewer reads the spec's whole work.

1. **The spec is the plan.** A spec PR carries a list form spec, as
   [Spec formats](#spec-formats) says. Its task list is the plan, its
   phases say what each PR lands, and a tick records each landed task.
   No issue, label or project holds task state.
2. **The PR is the tracker.** Each phase gets one draft PR on a
   create-only `phase/SPEC/PHASE` branch. Its body is the phase's task
   checklist, the branch and its lease commit are the claim, and `hold`
   on it stops the work. A spec under `specs/todo/` always has one:
   the session that merges a spec opens it, and every work-loop turn
   opens one that is missing, with no claim when it has no room.
3. **Helpers build, one integrator lands.** The session that holds a
   phase hands its ready tasks to fresh
   [helpers](skill/work-loop/SKILL.md#helpers), each in its own
   worktree. It merges their commits into the phase branch and pushes
   often. Each task is one commit that ticks its own line in the spec,
   so two ticks never conflict. Drafts skip code CI.
4. **Local review rounds in a fresh context.** Before any push to a
   ready PR, the author runs the checks it can run locally, then a fresh
   subagent that never saw the work runs the
   [lens-review](skill/lens-review/SKILL.md) skill on the local diff and
   posts nothing. It first picks a
   [risk tier](skill/lens-review/SKILL.md#risk-tier). A `high` PR, such
   as a spec, a one-way door, a CI, release or security change or a
   diff over 200 lines, gets each
   [lens](skill/lens-review/SKILL.md#lenses) in its own subagent at
   once. A `low` PR, such as tests, docs or code inside an approved
   design, gets one combined lens. On a fail the author fixes every case
   of each finding and a new fresh reviewer reviews again, as the work loop's
   [Review](skill/work-loop/SKILL.md#review) section says. After a pass
   the author pushes that commit. Once CI passes on it, the author posts
   the `review` status on that SHA and one comment that lists each
   round. A PR no author runs local rounds on, such as a person's, gets
   a pushed PR review. A repository may add rules, as
   [Review addendum](#review-addendum) says.
5. **The ruleset blocks merges.** [The ruleset](#the-ruleset) on
   `main` requires CI on three systems and the `review` status.

A small fix with no spec goes straight to a PR, as
[No-issue fixes](#no-issue-fixes) says. The
[repo-setup](skill/repo-setup/SKILL.md) skill readies a repository for all
of this once.

## Skills

A new loop session starts with the work-loop skill. A spec author runs the
spec-to-prs skill on the spec PR. A repository admin runs the repo-setup
skill once, before the first spec.

| Skill | Path | Purpose |
|---|---|---|
| [work-loop](skill/work-loop/SKILL.md) | `skill/work-loop/` | Claim, build and land phase PRs, unattended. |
| [spec-to-prs](skill/spec-to-prs/SKILL.md) | `skill/spec-to-prs/` | Lint a spec, post its task graph, then open its first phase PR. |
| [lens-review](skill/lens-review/SKILL.md) | `skill/lens-review/` | Review one local round, one pushed PR or one finished spec, for its spec, code and one-way doors, by risk tier. |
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
for f in work-loop spec-to-prs lens-review repo-setup rules.md scripts; do
  ln -s "$AVOOZL/skill/$f" "$SKILLS/$f"
done
```

The repo-setup folder also holds `lens-gate.yml`, the workflow it copies
into a repository with a merge queue, so install that folder whole.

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

## Phase PRs

A phase PR builds one phase of one spec. The work loop's
[Claim](skill/work-loop/SKILL.md#claim) section opens it with the
`claim` script.

| Part | Value |
|---|---|
| Branch | `phase/SPEC/PHASE`, created create-only through the API |
| Lease commit | `Claim SPEC/PHASE for SESSION`, the branch's first commit |
| Title | `Build SPEC`, or `Build SPEC: TITLE` for a named phase |
| Body | the `Spec:` line, the `## Tasks` checklist, `## Run` and the markers |

- **The claim.** Only one session can create the branch, so a second
  session that tries gets `taken`. A session with no room, or a person,
  may open the PR with no claim, and the next session with room claims
  it with a fast-forward lease commit, which only one session can make.
  A claim goes stale after 12 hours with no push, body edit or
  comment, and another session may then take it over.
- **The checklist.** The integrator writes it from the spec's ticks on
  the phase branch after each push, with `graph --checklist`. The spec
  holds the truth; the body is the view.
- **Steering.** A comment on the PR without the `<!-- minimal-agent -->`
  marker is a person steering the phase. The session follows it and
  replies.
- **Hold.** `hold` on the PR, with a stop comment, stops every push. A
  person removes it to let the work go on.
- **Landing.** Local review rounds, then ready, then CI on every
  required system, then the `review` status on the exact head, then a
  squash merge, as the work loop's
  [Land the phase](skill/work-loop/SKILL.md#land-the-phase) section
  says. The next phase's PR opens right after.
- **Taking `main`.** A phase branch takes `main` by a merge of
  `origin/main`, never a rebase or a force push.

A phase PR changes its spec only by ticking boxes, and the last phase
also moves the spec to `specs/done/`. Any other spec change goes through
a spec fix PR.

## Check the spec before you start it

A session checks a phase's spec right after it claims the phase. On the
first phase, it reads the whole spec against the default branch and
every spec that landed since, and checks each task is still needed,
fits what landed, can still meet its acceptance and doesn't clash with
another open spec. On a later phase, it checks only that phase's tasks.

- A wording or task fix that keeps the spec's goal goes in a spec fix
  PR, then the phase PR takes it in and work goes on.
- A task to delete or split, or a change to the spec's goal or design,
  puts `hold` on the phase PR with a stop comment that names the problem
  and the fix, and no session pushes to it until a person removes it.

The work-loop skill's
[Check the spec](skill/work-loop/SKILL.md#check-the-spec) section has the
full rules.

## Gate PRs only

Between phase PRs a repository can work fully locally. GitHub needs only
the claim, a checkpoint push at least every 6 hours, and
the landing. That fits a rewrite whose phases take hours of local work.

```sh
git config core.hooksPath .githooks
```

- **Local worktrees.** Each helper builds its task in its own worktree on
  a local branch, and the integrator merges it. Nothing but the phase
  branch is pushed.
- **A commit hook.** A repository may ship a `pre-commit` or
  `commit-msg` hook that runs its checks on every commit. A commit the
  hook fails is fixed or reverted before the next task's commit, so the
  phase branch stays green between gates.
- **No code CI on drafts.** CI that skips drafts, as repo-setup's
  [CI rules](skill/repo-setup/SKILL.md#plan) say, runs once per phase,
  when the PR is marked ready.

The work loop's [Gate PRs only](skill/work-loop/SKILL.md#gate-prs-only)
section has the rules.

## Spec-end review

When a spec's last phase lands, the session that saw it land starts one
fresh reviewer on the whole spec's merged work, every phase's squash
commit read as one change. It looks for what no one phase's review could
see: drift between phases, a requirement half met across them, or a join
no test covers. Its findings become a small fix spec or no-issue fixes.
It sets no status and never blocks a merge. The work loop's
[Spec-end review](skill/work-loop/SKILL.md#spec-end-review) section has
the steps.

## No-issue fixes

A small fix goes straight to a PR that no spec task covers. The ruleset
gates it with CI and the `review` status, and neither needs a spec.

```sh
gh pr list --repo mtdowling/avoozl --json number,headRefName \
  --jq '.[] | select(.headRefName | startswith("fix/")) | .number'
```

A PR whose head branch starts with `fix/` is a no-issue fix, a
person's too, so name a branch otherwise when it isn't one.

- **The bar.** The fix meets the four-part bar in
  [skill/rules.md](skill/rules.md#no-issue-fixes). Anything else becomes
  a task in a spec.
- **The claim.** A session creates a `fix/<slug>` branch through the API,
  as it creates a phase claim, so a second session with the same fix
  gets `taken` and picks again.
- **The body.** It follows the
  [no-issue PR body](skill/rules.md#no-issue-pr-body) template.
- **Review and merge.** The review reads the fix's acceptance from its
  plan, and fails a fix that misses the bar. It merges through the
  ruleset like a phase PR.
- **Resume and takeover.** A session resumes its own fix PR before it
  picks, and a stale one with a `claimed-by` marker is taken over like a
  stale phase PR.
- **Growth.** A fix that grows past the bar is closed, and its work goes
  into a small spec.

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
out. Sessions keep no log file. The work-loop skill's
[Run](skill/work-loop/SKILL.md#run) section has the rules.

## Private builds

To keep agent work out of a public repository, build in a private one
and publish the result. No skill does this for you: it is a way to set
the repositories up.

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

This costs three things: CI minutes in a private repository, an exclude
list to keep current, and a public history with no PR per phase.

## Spec formats

The spec-to-prs skill reads one format, list form. A spec is one file
at `specs/todo/<category>/<name>.md`, and moves to
`specs/done/<category>/<name>.md` in its last phase's PR. A spec under
`specs/done/` makes no graph and no phase PR.

A spec PR may also add the companion files its spec names by path, such
as its assignment or a breaking-change report, and the review checks
them in the same PR. Repository-wide review rules and CI land through
the repo-setup skill before the first epic, never in a spec PR.

Each spec gets a graph section with a Mermaid diagram, the one-way door
list when it has one, and a slim JSON of its phases and each open
task's `id`, `title`, `phase`, `depends_on`, `door` and `group`, folded
under `Task graph JSON`. The sections pack into as few
`<!-- spec-to-issues graph -->` comments as fit under 60,000 characters
each. The marker keeps the skill's old name. After the merge, the
spec-to-prs skill checks the merged spec against that JSON before it
opens the first phase PR. A loop that pushes to an open spec PR edits
the same comments.

### List form

The file's `## Tasks` section is a list of nested checkbox items, each
starting with a backtick slug. The slug is the task ID, which never
changes. Each leaf is one task, and its plain bullets are its
acceptance. A ticked leaf, or a leaf under a ticked group, has landed.
The file may also have front matter and `## Requirements` and
`## Design` sections. A leaf title may cite requirements, such as
`(R2)`, and the review checks that every requirement has a task.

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
the children of a group that ends in `(**PARALLEL**)` run at once. A
top-level item that ends in `(**PHASE**)` is a phase, which one PR
lands; every top-level item is a phase, or none is and the spec is one
phase, `all`. A `(**MANUAL**)` leaf is a task a person does: its phase PR
gets `hold` until the person ticks it. See the
[list form example](skill/spec-to-prs/examples/list.md).

### Child specs

A leaf may write another spec with a ``- Writes spec: `PATH` `` bullet,
and a later leaf may wait for every task of a spec with a
``- Depends on spec: `NAME` `` bullet. Neither bullet is an acceptance
line.

```markdown
- [ ] `segment-design` Write the segment design spec (**PHASE**)
  - Writes spec: `specs/todo/rewrite/segment.md`
  - The spec has `## Requirements`, `## Design` and `## Tasks`.
- [ ] `segment-check` Check the landed segment (**PHASE**)
  - Depends on spec: `segment`
  - `docs/validation/segment.md` records each check and its result.
```

The child lands with the phase that writes it, and then gets its own
phase PRs. A waiting task is built only once the named spec is under
`specs/done/`, so it sits in a later phase than its child's writer. The
spec-to-prs skill's [Child specs](skill/spec-to-prs/SKILL.md#child-specs)
section has the full rules.

### One-way doors

A `- Door: one-way: <why>` bullet under a leaf marks a task that adds,
changes or removes a public surface, such as a CLI flag, an export or a
config key. The graph section lists it. A task that opens none says
nothing about doors. The [One-way doors](skill/rules.md#one-way-doors)
section of `skill/rules.md` has the rules.

## Labels and markers

One label says what a session may do with a PR, and HTML comment markers
tie PRs, comments and reviews together.

| Label | Meaning |
|---|---|
| `hold` | Don't work this. Sessions push nothing to the PR until a person removes it, and its stop comment says why. |

A claim is stale when its PR had no push, body edit or comment for
12 hours, and another session may then take it over. Each session
works that out from the PR's times, so no label marks it.

The marker table, with the rule to copy each marker exactly, is in
[skill/rules.md](skill/rules.md#markers).

## Bot tag

Sessions post on GitHub as whatever login `gh` is signed in as, often a
person's own. So every comment, PR body, review body and stop comment a
skill writes starts with `(from bot)` as its own plain first line:

```markdown
(from bot)

Landed in #42.
<!-- minimal-agent -->
```

Sessions find posts by their markers, not by the tag. Commits and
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
new push needs new local rounds and a new post.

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

## Fixed values

Avoozl has no settings. A claim goes stale after 12 hours, a small PR is
at most 200 lines, the author runs every required check before each
local review round, and every post starts with `(from bot)`.
[skill/rules.md](skill/rules.md#fixed-values) states each value once.

## Move from task issues

A repository that used task issues moves once, by hand. No skill does
it, and nothing changes in any other repository.

```sh
gh issue list --repo OWNER/NAME --label task --state open --json number,title
```

1. Let each open task PR land, or close it with a comment.
2. In one spec PR, tick each landed task in its spec, so each spec's
   ticks match what merged, and change every other spec under
   `specs/todo/` too: drop its `PRs:` line, split it into
   `(**PHASE**)` items, or add one line that names the move. Each spec
   then has this PR as its newest, and its task graph section, posted
   as the spec-to-prs skill's
   [Post the graph](skill/spec-to-prs/SKILL.md#post-the-graph-on-the-spec-pr)
   step says, is the one its first phase checks, so no phase opens
   held.
3. Close each open task issue and each spec parent issue as not
   planned, with a comment that names the spec.
4. Disable the `Minimal` workflow with
   `gh workflow disable Minimal --repo OWNER/NAME`, then delete
   `.github/workflows/minimal.yml` and the `## Avoozl settings` section
   of `AGENTS.md` in one setup PR, and the label with
   `gh label delete task --repo OWNER/NAME --yes`.
5. Start the work loop. Its first turn opens a phase PR for each spec
   under `specs/todo/`.
