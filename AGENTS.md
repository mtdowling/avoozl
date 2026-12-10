# Working on Avoozl

Avoozl turns reviewed specs into GitHub issues that agent sessions work
through with five skills: `skill/spec-to-issues`, `skill/work-loop`,
`skill/lens-review`, `skill/issue-writer` and `skill/repo-setup`. GitHub
holds every piece of state, and the ruleset on
`main` blocks each merge until CI and the `review` status pass. The only
labels are `task` and `hold`.

Use a task worktree. Preserve other work and active sessions. Commit as the
owner's normal Git identity with a short imperative message and no added
attribution. Name the remote and branch in every push, and never force
push. Write a proposed spec in list form at
`specs/todo/<category>/<name>.md`, on a `spec/<name>` branch, and open its
PR into `main`. Read `.kiro/skills/writing-documentation/SKILL.md`
before writing docs, specs, prompts or skills. Follow the
[One-way doors](skill/rules.md#one-way-doors) section of `skill/rules.md` before adding
or removing anything public. A PR with no task issue that opens a
one-way door names each in a `## One-way doors` section of its body. A
small fix may go straight to a PR with no issue
when it meets the bar in
[`skill/rules.md`](skill/rules.md#no-issue-fixes); every spec task keeps
its issue.

The name `minimal` in `<!-- minimal-agent -->`, the `Minimal` workflow
and `minimal.yml` is a legacy name from the rewrite that cut Avoozl down
to skills; markers and workflow names are one-way doors, so it stays.

A claim branch stays until its holder or a person releases it, and
another session may take over a stale one. Keep credentials, real
workspace data, transcripts and screenshots outside Git.

The `Test Avoozl` workflow runs five checks on Linux, macOS and Windows.
Before you push, run the exact Bash commands in these steps of the `test` job
in [`.github/workflows/test.yml`](.github/workflows/test.yml).

- **Check whitespace in the change** runs `git diff --check` against the base.
  When running this step locally, set `BASE_REF` to the PR's base branch name
  (for example, `main`).
- **Check the Minimal workflow caller** checks that
  `.github/workflows/minimal.yml` has `workflow_call` and that
  `skill/repo-setup/minimal.yml` calls it at `@TAG` with `issues: write`.
- **Check each skill's front matter** checks that every `skill/*/SKILL.md`
  starts with front matter naming `name` and `description`.
- **Check each skill's harness manifest** checks that every skill folder has an
  `agents/openai.yaml` with exactly `display_name`, `short_description` and
  `default_prompt` under `interface:`.
- **Smoke-check the internal scripts** runs each script in
  `skill/scripts/internal/` with `sh`: `--help`, no arguments, `post`'s
  tag line, `lease`'s refusal of a full ref name, read-only `state`,
  `graph-check` and `rounds` calls, `ready` on the live state and on the
  fixtures in `test/ready/`, and `graph` on the spec-to-issues examples
  and the fixtures in `test/graph/`, whose output it compares with the
  expected files there. Set `GH_TOKEN` or sign in with `gh` to run it
  locally.

## Testing

Test behavior with direct in-process calls. Don't add a test that starts
a process, such as a CLI subprocess, a shell `mkdir`, `cp` or `rm`, or a
child script, when a direct call checks the same thing. Start a process
only when the test depends on one: the CLI, exit codes, output streams or
the process boundary itself. When you touch a test that starts a process
it doesn't need, convert it. Process starts are slow, worst on Windows,
and make tests flaky.

## Avoozl settings

Work-loop sessions merge the base into a branch and never rebase or force
push it.

- `STALE_HOURS`: 6
- `CHUNK_MAX`: 8
- `LENS_CHECKS`: run
- `SMALL_PR_LINES`: 200
- `SPEC_PR`: auto
- `BOT_TAG`: (from bot)

A key or a section that is missing takes the default shown here. A value
from a session's seed wins over this file.
