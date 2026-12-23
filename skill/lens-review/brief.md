# Review brief

Apply each section named in [What the review checks](SKILL.md#what-the-review-checks)
to the [review diff](SKILL.md#review-diff). On a follow-up, check the
rules and acceptance criteria the changes could affect and recheck open
findings. [Finished spec](#finished-spec) is for the finished spec review
alone. When you can't read the whole review diff, fail with a finding
that says so and names the files you didn't read, so the author holds
the PR as [Split a big phase](../rules.md#split-a-big-phase) says.

Read [rules.md](../rules.md) before you write a finding. Never ask for
what it forbids, such as a `## One-way doors` section in a body that
opens no door, which its [In a PR body](../rules.md#in-a-pr-body)
section rules out. A finding or note that rules.md contradicts is no
finding: drop it.

Style, naming, wording, taste and a design choice you would make
differently are never a finding: say one under **Minor** when it's worth
the author's time. Neither is size: a count of lines, files, areas or
tasks, such as the [small PR](../rules.md#small-prs) bar or the
[split bar](../rules.md#fixed-values), routes work and never fails a
review. Note a big PR or phase under **Minor**.

## Spec PR

Read the spec at the head and the
[spec-to-prs](../spec-to-prs/SKILL.md) skill. A spec is a `.md` file
under `specs/`. Fail on each of these:

- Coverage. Each requirement under `## Requirements`, such as `R2`, is
  cited by a task title or clearly met by a task's acceptance. Name each
  uncovered one. A spec with no `## Requirements` section has no coverage
  rule.
- A citation names nothing, such as `(R9)` in a spec with eight
  requirements.
- Order written only in prose, such as "do this first", "builds on
  `union-design`" or "after the spike". Order comes from nesting alone:
  items run in list order, and a group's children run at once only under
  `(**PARALLEL**)`. Prose that implies another order needs the list to
  say it.
- A task with no acceptance: no plain bullet of its own that states a
  result.
- Two tasks that can run at once (no dependency path between them) but
  edit the same file, so their helpers' commits would conflict. Name the
  file. Each task's tick of its own leaf line in the spec is no such
  edit, since leaf lines never touch.
- An acceptance line no test, command or reading of the tree can check.
- A spec under `specs/todo/` that `sh SCRIPTS/graph PATH`, run from the
  top of a checkout of `HEAD`, refuses, as the skill's
  [Check the graph](../spec-to-prs/SKILL.md#check-the-graph) says. Give
  each line it prints. A missing or stale
  [task graph block](../spec-to-prs/SKILL.md#the-task-graph-block) is
  one of them.
- On a phase PR with a `Writes spec: PATH` task: an acceptance line of
  that task the spec at `PATH` doesn't meet. Check each line, as the
  Code PR section does for a code task.
- One-way doors in the spec: a task that adds, changes or removes a public
  surface without a `- Door: one-way` bullet. For each one-way door,
  ask "could this stay internal, or be smaller?" Fail one with no stated
  consumer, one that duplicates an existing surface, and options nobody asked
  for. On a fail, list every one-way door in the review, one line each.

A regression here is a rule the spec meets at `origin/BASE` and fails at
`HEAD`, such as a requirement no task covers any more.

### Companions

A spec PR may add or change the companion files its spec names by path,
such as the spec's assignment or a breaking-change report, so the spec
and its companions are reviewed together. Read each companion in the
diff and fail on:

- a companion that contradicts the spec, or that the spec says the PR
  adds and the PR leaves out,
- a file in the PR that is neither a spec nor a companion one of its
  specs names, except on a phase PR, whose other files are its tasks'
  work and its [ride-along fixes](../rules.md#ride-along-fixes), and
- a repository-wide review rule, such as `.github/review.md`, or a CI
  workflow, even when the spec names it. Those land through the
  [repo-setup](../repo-setup/SKILL.md) skill before the first spec.

On a revision, fail a landed task, ticked at `origin/BASE`, whose box
or acceptance the PR changes. New work gets a new task with a new slug.

## Code PR

Check whether the PR at `HEAD` meets its acceptance criteria and
preserves existing behavior outside the intended change. Test plausible
counterexamples. Pass if no finding meets the evidence standard below.

- Check each acceptance criterion in scope with a concrete input, state
  or sequence of calls.
- Check affected callers, error paths that could lose data, relevant
  edge cases such as retries or concurrent runs, and platform differences
  such as Windows paths or line endings.
- Check that tests reach the changed branch and would fail if the
  expected behavior broke. For changed behavior and earlier findings,
  check nearby cases that could fail for the same reason.
- Check that the PR changes only what its task needs, plus any
  [check-printed spec fix](../rules.md#check-printed-spec-fixes), and
  that files the task deletes have no remaining importer, doc link or
  workflow step.
- For a small PR, whose head branch starts with `fix/`, check that its
  body is one plan checklist and that it opens no one-way door, as
  [rules.md](../rules.md#small-prs) says. Its size and the number of
  areas it changes are never a finding.

Read the code the change touches, not only the diff. Write a throwaway
test outside the checkout when it settles a doubt. For a PR that changes
only docs or skills, check that every link resolves, every command and
path it names exists or works as written, and every rule agrees with the
files it describes.

A real finding is one of these, each with evidence:

1. An acceptance line the head doesn't meet, with the case that shows it.
2. A bug you can reproduce, with `file:line` and a failing input or
   command.
3. A test gap that would let a bug land, with `file:line` and the test
   that would fail on a broken change but passes here.

A regression here is behavior that works at `origin/BASE` and breaks at
`HEAD`.

## One-way doors

Apply [rules.md's One-way doors section](../rules.md#one-way-doors) to the
diff, on every PR:

1. For each public surface the review diff touches, compare that surface
   at the PR's merge base and `HEAD`. List each export, CLI command or
   flag, config key, file format, workflow input, schema or other surface
   the PR adds, removes or widens, with `file:line`. A widening is a new
   parameter, option, field or accepted value on an existing surface.
2. A surface passes when the `Door:` bullet of a task the PR must meet
   names it, in the spec at `origin/BASE`, or on a PR with no spec task
   its `## One-way doors` section does. A deletion passes the same way.
3. Fail on each failure that
   [rules.md](../rules.md#one-way-door-failures) lists.
4. When the diff changes no public surface, the review lists no surface
   change. Step 3 still checks the PR body.

## Finished spec

Read the spec, the merged change and the acceptance bullets of each
task in the spec, as the skill's
[Review a finished spec](SKILL.md#review-a-finished-spec) section
gives them. Each task already passed its own review, so look for what
no single PR's review could see:

- A requirement the merged change as a whole doesn't meet, even when
  every task met its own acceptance.
- Drift between phases: a design one phase landed that a later phase
  built against differently.
- A seam between tasks: code or text one task changed that another
  task's code still calls or reads the old way, or two tasks that each
  wrote the same helper or rule.
- Leftovers: code, flags, files, tests or doc links a later task left
  dead.
- A test gap across tasks: behavior that spans two tasks' code with no
  test that reaches it.

A real finding has evidence, as the [Code PR](#code-pr) section asks,
with its `file:line` at `origin/BASE`. A gap a later commit on `BASE`
already fixed is no finding.
