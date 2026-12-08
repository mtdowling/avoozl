# Design lens

Read the spec at the head, the spec-to-issues skill
(`skill/spec-to-issues/SKILL.md`) and the newest graph comment on the PR,
the one starting `<!-- spec-to-issues graph -->`. Fail on each of these:

- Coverage. A design doc: each requirement under `## Requirements` (such
  as `R2`, or `R2.1` when it lists criteria) is cited by a task title or
  clearly met by a task's acceptance. A Kiro spec: each acceptance
  criterion in `requirements.md` (`N.M`, item M under
  `#### Acceptance Criteria` in `### Requirement N`) is cited by some
  `_Requirements:_` or `**Validates:**` line. Name each uncovered one.
  A list form spec: the same rule as a design doc. A spec with no
  `## Requirements` section has no coverage rule.
- A citation names nothing, such as `_Requirements: 9.9_` in a spec with
  eight requirements.
- A Kiro spec renumbered requirements or tasks. Compare
  `requirements.md` and `tasks.md` with the base branch
  (`git diff origin/BASE...HEAD -- PATH`). A criterion or task that kept
  its number but changed meaning, or moved to a new number, shifts every
  citation and issue ID after it. Ask for new items at the end.
- Order written only in prose, such as "do this first", "builds on task
  3" or "after the spike", with no matching `Depends on:` line. In a Kiro
  spec, tasks run in list order unless a `Depends on:` line says
  otherwise, so prose that implies parallel work also needs the line. In
  a list form spec, order comes from nesting alone: items run in list
  order, and a group's children run at once only under `(**PARALLEL**)`.
  Prose that implies another order needs the list to say it.
- A task or Kiro sub-task with no acceptance: no bullet of its own that
  states a result, and no cited criterion.
- Two tasks that can run at once (no dependency path between them) but
  edit the same file, so their PRs would conflict. Name the file.
- A task too large for one reviewable PR, or an acceptance line no test,
  command or reading of the tree can check.
- The graph comment is missing, or its JSON differs from the spec. Parse
  the spec again by the skill's rules and compare every task's ID, title,
  `depends_on`, acceptance and labels. The Mermaid diagram must draw the
  JSON's tasks and links and nothing else. The `blobs` must be the head's
  blob SHAs (`git hash-object PATH`).
- The dependencies have a loop or name an unknown ID.
- A list form graph whose `depends_on` lists don't follow the nesting, as
  the skill's list form rules say, or that keeps a skipped leaf in a
  `depends_on`.
- A projected spec, with `projected: true`: run the skill's old PR read
  and compare the graph's `skipped` list, each issue's `old_pr` and the
  skipped and held lines under the diagram with the live PRs. Name each
  task whose PR merged or opened but isn't listed, and each listed one
  the PRs don't match.
- On a revision: a task that is closed on GitHub and whose text changed
  must appear in the comment's `Changes` list, since its issue stays
  closed. Check with
  `gh issue list --repo REPO --label spec:SPEC --state closed --json number,title`.

- Doors, by [doors.md](../../doors.md): a task that adds, changes or
  removes a public surface without a `Door: one-way` line, a two-way task
  that is really one-way, and a graph comment whose one-way list or
  `door` fields differ from the spec. For each one-way door, ask "could
  this stay internal, or be smaller?" Fail one with no stated consumer,
  one that duplicates an existing surface, and options nobody asked for.
  List every one-way door in the review, one line each.

A design choice you would make differently is never a finding. Say it
under **Minor**.

When the PR has earlier lens reviews, fail the head only on an earlier
finding still present, a real finding in text changed since the newest
reviewed head, or a rule still unmet. List any other new finding under
**Minor**.
