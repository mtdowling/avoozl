# Working on Avoozl

Avoozl turns reviewed specs into phase PRs that agent sessions build and
land with four skills: `skill/spec-to-prs`, `skill/work-loop`,
`skill/lens-review` and `skill/repo-setup`. The spec on `main` is the
plan, GitHub holds the rest of the state, and the ruleset on `main`
blocks each merge until CI and the `review` status pass. The only label
is `hold`.

Use a task worktree. Preserve other work and active sessions. Commit as the
owner's normal Git identity with a short imperative message and no added
attribution. Name the remote and branch in every push, and never force
push. Write a proposed spec in list form at
`specs/todo/<category>/<name>.md`, on a `spec/<name>` branch, and open its
PR into `main`. Read `.kiro/skills/writing-documentation/SKILL.md`
before writing docs, specs, prompts or skills. Follow the
[One-way doors](skill/rules.md#one-way-doors) section of `skill/rules.md` before adding
or removing anything public. A PR with no spec task that opens a
one-way door names each in a `## One-way doors` section of its body. A
small fix may go straight to a PR with no spec when it meets the
[small PR](skill/rules.md#small-prs) bar.

The name `minimal` in `<!-- minimal-agent -->` is a legacy name from the
rewrite that cut Avoozl down to skills; markers are one-way doors, so it
stays.

A phase branch is never deleted, and another session may take over a
stale claim. Keep credentials, real
workspace data, transcripts and screenshots outside Git.

The `Test Avoozl` workflow runs four checks on Linux, macOS and Windows.
Before you push, run the exact Bash commands in these steps of the `test` job
in [`.github/workflows/test.yml`](.github/workflows/test.yml).

- **Check whitespace in the change** runs `git diff --check` against the base.
  When running this step locally, set `BASE_REF` to the PR's base branch name
  (for example, `main`).
- **Check each skill's front matter** checks that every `skill/*/SKILL.md`
  starts with front matter naming `name` and `description`.
- **Check each skill's harness manifest** checks that every skill folder has an
  `agents/openai.yaml` with exactly `display_name`, `short_description` and
  `default_prompt` under `interface:`.
- **Smoke-check the internal scripts** runs each script in
  `skill/scripts/internal/` with `sh`: `--help`, no arguments, `post`'s
  tag line, `lease`'s refusal of a full ref name, `claim` and `state` on
  the stand-in `gh` in `test/claim/`, `claim` and `ready` with the CR LF
  `jq` in `test/crlf/`, `body` on a fixture, a moved spec and a spec
  PR body, `graph --write` on a stale block, read-only `state` and `rounds` calls,
  `ready` on the live state and on the fixtures in `test/ready/`, and
  `graph` on the spec-to-prs examples and the fixtures in `test/graph/`,
  `--checklist` included, whose output it compares with the expected
  files there. Set `GH_TOKEN` or sign in with `gh` to run it
  locally.

## Testing

Test behavior with direct in-process calls. Don't add a test that starts
a process, such as a CLI subprocess, a shell `mkdir`, `cp` or `rm`, or a
child script, when a direct call checks the same thing. Start a process
only when the test depends on one: the CLI, exit codes, output streams or
the process boundary itself. When you touch a test that starts a process
it doesn't need, convert it. Process starts are slow, worst on Windows,
and make tests flaky.
