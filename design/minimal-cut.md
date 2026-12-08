# Minimal Avoozl cut

On `exp/minimal`, GitHub holds the state and blocks merges, and agent
sessions do the work with three skills: `skill/spec-to-issues`,
`skill/work-loop` and `skill/lens-review`. This cut deletes the Avoozl code
those skills replace, until no Avoozl code remains on the branch.

Each task lands as one PR into `exp/minimal`. The tree passes its CI after
every landing.

## Requirements

- R1. The driver loop and its entry points are gone: `src/pass.ts`,
  `src/cli.ts`, `src/index.ts` and the package's `bin` and `exports`.
- R2. Projects sync is gone: the board setup, the row sync and the epic
  boards.
- R3. The gate App, its setup, check pinning and the gate workflows are
  gone.
- R4. Polling, ETag and activity cursors, the heartbeat and the delay and
  monitoring notices are gone.
- R5. Claims, handoff, identity and the stored-state migration are gone.
- R6. Stacks, queue caps and queue jumps are gone.
- R7. The rest of the runtime is gone: the state ledger, the GitHub
  client, policy, progress and integration.
- R8. The spec parser and the linter are gone, and with them the
  TypeScript toolchain. CI still runs on every PR into `exp/minimal` and
  every push to it, with the job names `test (ubuntu-latest)`,
  `test (macos-latest)` and `test (windows-latest)` that the ruleset
  requires.
- R9. The README and `docs/` describe minimal Avoozl: the two spec
  formats, the three skills, the labels and the ruleset. Old specs,
  pilot files, templates and Avoozl config files are gone.
- R10. The minimal pieces stay: the three skills,
  `.github/workflows/minimal.yml`, `design/` and `.kiro/specs/`.

## Rules for every task

- Follow `skill/doors.md`. A task with a `Door:` line deletes the
  public surface it names and nothing else public.
- Delete each named file outright, with its tests. A test that only
  helps a deleted file goes too.
- Leave every file another open task names alone. A task's PR touches
  only its own files, plus the lines that import or mention them.
- Keep `npm test`, `npm run typecheck`, `npm run build`,
  `npm run format:check`, `npm run nocheck`, `npm run dup` and
  `git diff --check` passing while they exist.

## Tasks

### T1 Cut the driver out of the runtime (R1)

Depends on: none
Door: one-way: deletes the `avoozl` CLI, its `bin` and its exported API.

This task is serial on purpose: `src/pass.ts` imports nearly every module,
so the deletions after it can't run in parallel until it is gone.

- `src/pass.ts`, `src/cli.ts`, `src/index.ts`, `src/graph.ts` and
  `src/gate-epics.ts` are gone, with every test that runs the pass:
  each test that imports or runs them or imports `test/epic-fixtures.ts`,
  such as `test/cli-version.test.ts`, and the fixtures files only those
  tests use.
- No file under `src/`, `scripts/` or `test/` imports a deleted file.
  Types the remaining modules took from `src/pass.ts`, such as `Report`,
  `Row` and `Context`, move into the module that uses them or are
  dropped with the code that used them.
- `src/state.ts` no longer imports `src/projects-sync.ts`.
- `package.json` has no `bin`, `exports` or `pack:smoke`, and
  `scripts/check/package.ts` is gone. The `Test Avoozl` workflow no
  longer runs `npm run pack:smoke` or `npm pack`.
- The checks in the rules above pass.

### T2 Delete Projects sync (R2)

Depends on: T1

- `src/projects-setup.ts`, `src/projects-sync.ts`, `src/epic-boards.ts`,
  `scripts/projects-check.ts`, `scripts/projects-proof.ts` and
  `scripts/projects-rows-proof.ts` are gone.
- Every `test/projects-*.ts` file is gone.
- No remaining file imports a deleted one, and the checks pass.

### T3 Delete the gate App and its workflows (R3)

Depends on: T1
Door: one-way: deletes `avoozl-gate.yml`, which other repos call at `@v0`.

- `src/gate-setup.ts`, `src/answer.ts`, `src/setup.ts`,
  `src/policy-check.ts` and `src/workflows.ts` are gone.
- `.github/workflows/avoozl.yml`, `.github/workflows/avoozl-gate.yml`,
  `.github/workflows/avoozl-hop.yml`, `templates/gate/`,
  `scripts/check/gate-caller.ts`, `scripts/apply-branch-updates.ts`,
  `scripts/open-spec-issues.ts` and `scripts/label-spec-issues.ts` are
  gone.
- The tests of those files, such as `test/gate-setup.test.ts`,
  `test/gate-caller.test.ts`, `test/policy-check.test.ts` and
  `test/workflows.test.ts`, are gone.
- No remaining file imports a deleted one, and the checks pass.

### T4 Delete polling and monitoring (R4)

Depends on: T1

- `src/activity.ts`, `src/delay.ts`, `src/notice.ts` and `src/health.ts`
  are gone, with their tests, such as `test/polling.test.ts`.
- No remaining file imports a deleted one, and the checks pass.

### T5 Delete claims handoff and identity (R5)

Depends on: T1

- `src/handoff.ts`, `src/migrate.ts`, `src/sync.ts`, `src/host.ts`,
  `src/review.ts`, `src/removed.ts`, `src/identity.ts` and
  `scripts/claim-ref-proof.ts` are gone, with their tests, such as
  `test/claim-ref-proof.test.ts` and `test/claim-refs-docs.test.ts`.
- No remaining file imports a deleted one, and the checks pass.

### T6 Delete stacks and queue jumps (R6)

Depends on: T1

- `src/stack-rebase.ts`, `src/named-jump.ts`, `src/queue-jump.ts`,
  `src/task-sets.ts`, `scripts/stack-proof.ts` and
  `scripts/merge-queue-proof.ts` are gone, with their tests, such as
  `test/stack-rebase-git.test.ts`, `test/stack-proof.test.ts` and
  `test/merge-queue-proof.test.ts`.
- No remaining file imports a deleted one, and the checks pass.

### T7 Delete the rest of the runtime (R5) (R6) (R7)

Depends on: T2, T3, T4, T5, T6
Door: one-way: deletes the state reader, `/avoozl` commands and `AVOOZL_*` vars.

- Under `src/`, only `src/plan.ts` and `src/spec/` remain.
  `src/plan.ts` no longer imports `src/branch.ts`.
- `scripts/proof-kit.ts` and `scripts/release.ts` are gone, with their
  tests.
- Every remaining test file tests `src/plan.ts`, `src/spec/` or the
  repository's docs and workflows.
- The checks pass.

### T8 Delete the spec parser and the linter (R8) (R10)

Depends on: T7
Door: one-way: deletes the spec format's parser and the npm package.

- `src/`, `test/`, `scripts/`, `tsconfig.json`, `tsconfig.build.json`,
  `biome.json`, `.jscpd.json`, `package.json` and `package-lock.json`
  are gone.
- `.github/workflows/test.yml` keeps its triggers and its three
  `test (${{ matrix.os }})` jobs. Each job checks out the tree and runs
  `git diff --check` against the base and a check that every
  `skill/*/SKILL.md` starts with front matter naming `name` and
  `description`. A PR into `exp/minimal` and a push to it both run it.
- `.github/workflows/minimal.yml` is unchanged.

### T9 Describe minimal Avoozl in the README and docs (R9)

Depends on: T8
Chunk: docs

- `README.md` says what minimal Avoozl is in one screen: specs become
  issues, sessions run the work loop, lenses review in a fresh context,
  and the ruleset on `exp/minimal` blocks merges. It links each skill.
- `docs/` holds one page per subject: the two spec formats, the labels
  and markers, and the ruleset with its required statuses. Each page is
  listed in `docs/README.md`.
- No doc names a deleted command, file or workflow.

### T10 Delete the old specs and config (R9)

Depends on: T9
Chunk: docs
Door: one-way: deletes two config formats and the `avoozl-epic` skill.

- `specs/`, `pilot/`, `templates/`, `skill/avoozl-epic/`,
  `.agents/skills/avoozl-epic`, `.claude/skills/avoozl-epic`,
  `.avoozl.json`, `.github/avoozl-toolkit.json` and `docs/images/` are
  gone.
- The code lens brief lives only in `skill/lens-review/briefs/code.md`.
- No file links to a deleted path.

### T12 Describe the minimal tree in AGENTS.md (R9)

Depends on: T10

- `AGENTS.md` names no deleted file, command or check.
- `AGENTS.md` lists the checks the `Test Avoozl` workflow still runs and
  keeps the commit and push rules.
