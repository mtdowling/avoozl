# Design lens

Read the spec at the head, the spec-to-issues skill
(`skill/spec-to-issues/SKILL.md`) and the newest graph comment on the PR,
the one starting `<!-- spec-to-issues graph -->`. A spec is a `.md` file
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
  edit the same file, so their PRs would conflict. Name the file.
- A task too large for one reviewable PR, or an acceptance line no test,
  command or reading of the tree can check.
- A child spec bullet the skill's
  [Child specs](../../spec-to-issues/SKILL.md#child-specs) rules refuse:
  a `Writes spec:` path outside `specs/todo/` or one already used, a
  `Depends on spec:` name that is no spec and no leaf's child, a waiting
  leaf that doesn't depend on its child's writing leaf, a spec that
  depends on itself through the specs it names, and a `PRs: one` line in
  a spec with a `Writes spec:` leaf.
- On a task PR whose task issue has a `<!-- writes-spec: PATH -->`
  marker: an acceptance line of that issue the spec at `PATH` doesn't
  meet. Check each line, as the code lens does for a code task.

The graph rules below apply to a spec under `specs/todo/`. Skip them for
a spec under `specs/done/` and for a removed spec file, which make no
graph, and still check every other rule.

- The graph comment is missing, or its JSON differs from the spec. Parse
  the spec again by the skill's rules and compare every task's ID, title,
  `depends_on`, `writes_spec`, `depends_on_specs`, acceptance and labels.
  The Mermaid diagram must draw the JSON's tasks and links, one node per
  spec a `writes_spec` or `depends_on_specs` names with an arrow from its
  writing task and one to each task that waits on it, and nothing else.
  The `blobs` must be the head's blob SHAs (`git hash-object PATH`).
- The dependencies have a loop or name an unknown ID.
- A graph whose `depends_on` lists don't follow the nesting, as the
  skill's list form rules say, or that keeps a skipped leaf in a
  `depends_on`.
- A projected spec, with `projected: true`: run the skill's old PR read
  and compare the graph's `skipped` list, each issue's `old_pr` and the
  skipped and held lines under the diagram with the live PRs. Name each
  task whose PR merged or opened but isn't listed, and each listed one
  the PRs don't match.
- On a revision: a task that is closed on GitHub and whose text changed
  must appear in the comment's `Changes` list, since its issue stays
  closed. Check with the closed sub-issues of the spec's parent issue,
  found as the spec-to-issues skill's
  [Parent issue](../../spec-to-issues/SKILL.md#parent-issue) section
  says:
  `gh api --paginate "repos/REPO/issues/PARENT/sub_issues?per_page=100" --jq '.[] | select(.state == "closed") | [.number, .title] | @tsv'`.

- Doors, by [doors.md](../../doors.md): a task that adds, changes or
  removes a public surface without a `- Door: one-way` bullet, a two-way task
  that is really one-way, and a graph comment whose one-way list or
  `door` fields differ from the spec. For each one-way door, ask "could
  this stay internal, or be smaller?" Fail one with no stated consumer,
  one that duplicates an existing surface, and options nobody asked for.
  List every one-way door in the review, one line each.

A design choice you would make differently is never a finding. Say it
under **Minor**.

When the PR has earlier lens reviews, fail the head only on an earlier
finding still present, a real finding in text changed since the newest
reviewed head, a rule still unmet, or a regression: a rule the spec
meets at `origin/BASE` and fails at `HEAD`, such as a requirement no
task covers any more, shown with the same evidence as any finding. A
regression fails the head on any round. List any other new finding
under **Minor**.
