# Review brief

Review the diff `git diff origin/BASE...HEAD`. For a stacked PR, `BASE`
is its base branch, the lower PR's branch, not `main`. Apply each section
below that the skill's
[What the review checks](SKILL.md#what-the-review-checks) list names for
this PR. Each section is one [lens](SKILL.md#lenses). A `low`
[tier](SKILL.md#risk-tier) review applies only the Code PR section and
the addendum, in one pass. One review and one verdict cover every
section. The [Finished spec](#finished-spec) section is for the
skill's finished spec review alone.

Style, naming, wording and taste are never a finding, and neither is a
design choice you would make differently: say it under **Minor** when
it's worth the author's time.
Earlier reviews limit the findings as the skill's step 3 says: from
review 3 on, an unmet acceptance line or rule fails only when an earlier
review named it or it is in text or code changed since the newest
reviewed head.

## Spec PR

Read the spec at the head, the
[spec-to-issues](../spec-to-issues/SKILL.md) skill and the PR's graph
comments, those whose body contains `<!-- spec-to-issues graph -->`.
A comment may hold several specs' sections: a spec's section is the one
whose JSON `path` names it. A spec is a `.md` file under `specs/`.
Fail on each of these:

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
  edit the same file, so their PRs would conflict. Name the file.
- A task too large for one reviewable PR, or an acceptance line no test,
  command or reading of the tree can check.
- A spec that `sh SCRIPTS/graph PATH` refuses, as the skill's
  [Check the graph](../spec-to-issues/SKILL.md#check-the-graph) step
  says. Give each line it prints, with its file and line.
- On a task PR whose task issue has a `<!-- writes-spec: PATH -->`
  marker: an acceptance line of that issue the spec at `PATH` doesn't
  meet. Check each line, as the Code PR section does for a code task.
- One-way doors in the spec: a task that adds, changes or removes a public
  surface without a `- Door: one-way` bullet, and a graph section whose
  one-way list or `door` fields differ from the spec. For each one-way door,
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
  specs names, and
- a repository-wide review rule, such as `.github/review.md`, or a CI
  workflow, even when the spec names it. Those land through the
  [repo-setup](../repo-setup/SKILL.md) skill before the first epic.

### The graph

These rules apply to a spec under `specs/todo/`. Skip them for a spec
under `specs/done/` and for a removed spec file, which make no graph, and
still check every other rule. They replace a separate graph status: the
review's own verdict covers them.

- The spec's graph section is missing or differs from the spec at the
  head: `sh SCRIPTS/graph-check REPO PR PATH HEAD`, run from the top of
  a checkout of `HEAD`, prints anything but `match`. It parses the spec
  with `graph` and compares the section's Mermaid diagram line for line
  and its JSON, blobs included, so a push makes a new head and the
  section must be edited after it. Give its output as the evidence.
- The section's JSON is not folded in
  `<details><summary>Issue graph JSON</summary>`, or the spec's JSON
  appears in more than one graph comment.
- The one-way door list doesn't name each one-way leaf with its `Door:`
  reason.
- On a revision: a task that is closed on GitHub and whose text changed
  must appear in the section's `Changes` list, since its issue stays
  closed. Check with the closed sub-issues of the spec's parent issue,
  found as the spec-to-issues skill's
  [Parent issue](../spec-to-issues/SKILL.md#parent-issue) section says:

```sh
gh api --paginate "repos/REPO/issues/PARENT/sub_issues?per_page=100" \
  --jq '.[] | select(.state == "closed") | [.number, .title] | @tsv'
```

## Code PR

Try to break the PR at `HEAD`. Assume it has a bug and look for it. Pass
when you can't find a real one.

- For each acceptance line of every task issue the body names, look for
  a concrete case where the head doesn't meet it: an input, a state or a
  sequence of calls.
- Look for behavior that breaks: a caller the change missed, an error
  path that loses data, a branch that returns the wrong result, a
  platform difference such as Windows paths or line endings.
- Look for missing or weak tests that would let a bug through: a test
  that passes on the old code, asserts too little or never reaches the
  new branch.
- Look for edge cases: empty, missing or duplicate input, limits,
  ordering, retries and concurrent runs.
- For each changed behavior, and each case an earlier review failed,
  check the nearby cases that could fail for the same reason: the same
  check on another input or path, another branch of the same condition,
  the same fix needed in a sibling file. Trace each caller the change
  affects.
- Check that the PR changes only what its task needs, and that files the
  task deletes have no remaining importer, doc link or workflow step.
- For a no-issue fix, whose head branch starts with `fix/`, check each
  part of the bar in [rules.md](../rules.md#no-issue-fixes). Each part
  it fails is a real finding.

Read the code the change touches, not only the diff. The coordinator
runs the checks AGENTS.md names, or reads the head's CI results, as the
skill's steps 1 and 4 say. Write a throwaway test outside the checkout
when it settles a doubt. For a PR that changes only docs or skills, check that every link
resolves, every command and path it names exists or works as written,
and every rule agrees with the files it describes.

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

1. List the net change in public surface: each export, CLI command or
   flag, config key, file format, workflow input, schema or other surface
   that the diff adds, removes or widens, with `file:line`. A widening is
   a new parameter, option, field or accepted value on an existing
   surface.
2. Read the `Door:` line of each task issue the body names with a
   `task-issue` marker, when it has one. A surface that any one of them names passes. A
   PR with no task issue, such as a fix a person asked for or a no-issue
   fix, names them in a `## One-way doors` section of its body, and
   has no such section when it opens none.
3. Fail on each failure that
   [rules.md](../rules.md#one-way-door-failures) lists.
4. Pass when every surface change is one an issue names. A deletion that
   shrinks the surface passes when an issue names it. When the diff
   changes no public surface, the review says nothing about doors. A
   spec PR
   changes no public surface itself: check only that the PR adds no file
   outside the spec and its [companions](#companions).

A one-way door failure is a finding like any other. The review adds no label
for it.

## Finished spec

Read the spec and the merged change, as the skill's
[Review a finished spec](SKILL.md#review-a-finished-spec) section
gives them, and the acceptance of each task issue, the sub-issues of
`P`, with `gh issue view N --repo REPO`. Each task already passed its own review, so look for what
no single PR's review could see:

- A requirement the merged change as a whole doesn't meet, even when
  every task met its own acceptance.
- A seam between tasks: code or text one task changed that another
  task's code still calls or reads the old way, or two tasks that each
  wrote the same helper or rule.
- Leftovers: code, flags, files, tests or doc links a later task left
  dead.
- A test gap across tasks: behavior that spans two tasks' code with no
  test that reaches it.

A real finding has evidence, as the [Code PR](#code-pr) section asks,
with its `file:line` at `origin/BASE`. A gap a later commit on `BASE`
already fixed is no finding. Style and taste are never a finding.
