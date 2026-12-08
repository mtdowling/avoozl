# Project a merged spec

Part of the [spec-to-issues](SKILL.md) skill. Its names, such as
`REPO`, `BASE`, `SPEC` and `PATH`, mean what the skill says.

A spec that merged before it had a graph gets one through a projection PR
into `BASE`. The PR adds `projected: true` to the spec's front matter,
and makes the front matter when the file has none. The design lens
judges an old spec's task text as it judges a new one's, so the PR may
also revise the tasks to fix what that lens finds, such as a missing
door, an acceptance line no one can check, an order given only in prose
or a task too big for one PR, and it may tick boxes as the
shortcut below says. It changes nothing else in the spec.

```markdown
---
projected: true
---
```

The graph comment, the `spec/graph` status and the design lens then apply
as on any spec PR, and the PR merges like one. The create step then runs
as usual. Every graph, create and re-sync of a spec with `projected: true`
first repeats the old PR read below, so a task an old PR landed never
looks new.

The old PR read lists every PR into `BASE` once, paged, live at the time
of the graph, create or re-sync step that runs it:

```sh
gh api --paginate "repos/REPO/pulls?base=BASE&state=all&per_page=100" \
  --jq '.[] | [.number, .head.ref, .state, .merged_at // ""] | @tsv'
```

For a spec with `repo`, the read lists the destination's PRs instead:
use the destination in place of `REPO`, and its default branch in place
of `BASE`, read with `gh api repos/OWNER/NAME --jq .default_branch`.

Keep the PRs whose head is `avoozl/SPEC/ID` or `avoozl/SPEC/ID-N`, with
`N` digits. A head matches the longest slug it can, so
`avoozl/SPEC/union-2` belongs to a leaf `union-2` when one exists and to
`union` otherwise. A head that matches no leaf changes nothing. Then sort
each leaf:

- **Skipped**: its box is ticked, it sits under a ticked group, or one of
  its PRs merged. It makes no issue. The graph JSON's `"skipped"` list
  names it with its `"reason"`, `ticked` or `merged`, and for `merged`
  its `"pr"`, with keys in the order `id`, `reason`, `pr`.
- **Waits on an old PR**: none of its PRs merged, but one is open. Its
  issue is made as usual, with `"old_pr": N` in its JSON entry, and its
  body names the PR, as step 4 of
  [Create the issues](SKILL.md#create-the-issues-after-the-merge) says.
  Work-loop sessions don't claim it while that PR is open.
- Any other leaf makes an ordinary issue, and so does a leaf whose old
  PRs all closed unmerged.

A leaf with several merged old PRs names the highest number in `"pr"`. One
with several open old PRs names the highest in `"old_pr"`. A projected
graph always has `"skipped"`, `[]` when nothing is skipped. Other graphs
have no `"skipped"`.

A skipped leaf leaves every `depends_on`. Each leaf that named it names
what the skipped leaf depended on instead, until no skipped ID is left,
once each, in file order. A projected graph's JSON looks like this:

```json
{
  "spec": "nupp-unions",
  "path": "specs/todo/nupp-unions.md",
  "format": "list",
  "prs": "one",
  "blobs": {
    "specs/todo/nupp-unions.md": "3f1c0de0a1b2c3d4e5f60718293a4b5c6d7e8f90"
  },
  "skipped": [
    {
      "id": "union-design",
      "reason": "merged",
      "pr": 812
    },
    {
      "id": "union-fixtures",
      "reason": "ticked"
    }
  ],
  "issues": [
    {
      "id": "union-generator",
      "title": "Generate the union type",
      "depends_on": [],
      "door": "two-way",
      "old_pr": 815,
      "group": "union-build",
      "acceptance": [
        "The generated decoder keeps an unknown variant's name and value."
      ],
      "labels": [
        "task"
      ]
    },
    {
      "id": "union-accept",
      "title": "Test the decoder against both fixtures",
      "depends_on": [
        "union-generator"
      ],
      "door": "two-way",
      "acceptance": [
        "The compatibility test passes for both variants."
      ],
      "labels": [
        "task"
      ]
    }
  ]
}
```

An old PR may land between the graph and the merge. The create step then
skips its task too, as if its reason were `merged`, rewrites the
`depends_on` around it and names it in its closing comment. Any other
difference stops the create step, as it always does.

Shortcut: an old PR that landed several tasks from the first task's
branch skips only that first task. Tick the other boxes in the projection
PR.
