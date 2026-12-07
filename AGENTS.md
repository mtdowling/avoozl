# Working on Avoozl

Avoozl reads approved specs, assigns ready tasks to a coding host, verifies
checks and reviews on the candidate commit, and records the verified merge.
Git refs and GitHub hold the durable state. The host owns agent sessions,
credentials and scheduling.

Use a task worktree. Preserve other work and active sessions. Commit as the
owner's normal Git identity with a short imperative message and no added
attribution. Write a proposed spec at `specs/todo/<category>/<name>.md` on
`spec/<name>` for owner approval. Read
`.kiro/skills/writing-documentation/SKILL.md` before writing docs, specs,
prompts or skills. When a spec or PR changes how Avoozl keeps CI moving,
such as sets, base updates, the merge queue, jumps, the cap, trains, delay
diagnosis or their settings, update `docs/keep-ci-moving.md` with it. Mark
unreleased work as in progress, and move it into the body once it lands.

The CLI commands in `src/cli.ts` share `src/plan.ts` and `src/pass.ts` with
library consumers. Keep task syntax in `src/spec/` and worker-specific
behavior in the host. A disconnected worker retains its claim until the
holder releases it. Check plan approval, implementation, integration and
publication separately. Use isolated fixtures for tests. Keep credentials,
real workspace data, transcripts and screenshots outside Git.

Run `npm run format` before committing. Run `npm test`, `npm run typecheck`,
`npm run build`, `npm run format:check` and `git diff --check`. Run
`npm run dup:changed` before updating a PR. Share repeated code and lower
the baseline with `npm run dup -- --update` when duplication falls. Keep
TypeScript erasable and strictly checked. Run `npm run nocheck` to verify
that no file turns off type checking. Use `npm pack` to exercise the same
package laptop sessions and external runners install.
