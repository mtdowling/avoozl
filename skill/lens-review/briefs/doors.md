# Doors lens

Apply [doors.md](../../doors.md) to the diff, `git diff origin/BASE...HEAD`.
For a stacked PR, `BASE` is its base branch, the lower PR's branch, not
`main`.

1. List the net change in public surface: each export, CLI command or
   flag, config key, file format, workflow input, schema or other surface
   from doors.md that the diff adds, removes or widens, with
   `file:line`. A widening is a new parameter, option, field or accepted
   value on an existing surface.
2. Read the `Door:` line and `one-way-door` label of every task issue
   the body names with a `task-issue` marker. A surface that any one of
   them names passes. A PR with no task issue, such as a fix a person
   asked for or a no-issue fix with `<!-- no-issue-fix -->`, names its
   doors in a `## Doors` section of its body, or names none.
3. Fail on each of these, as a finding. This is the one list of door
   failures:
   - A one-way door none of the issues names. A no-issue fix may have
     only two-way doors, so any one-way door in it is a finding.
   - A new export with no consumer outside its module. Search the tree
     for importers.
   - A parameter, option or field beyond what the issue asks for.
   - A public type that exposes an internal type.
4. Pass when every surface change is one an issue names. A deletion
   that shrinks the surface passes when an issue names it. When the diff
   changes no public surface, the body starts with `All two-way.`. A
   short **Minor** list may follow, then the markers. A spec PR changes
   no public surface itself: its doors lens checks only that the PR adds
   no file outside the spec.
5. On a fail, add `needs-human` to the PR and to its issue after posting
   the review: `gh pr edit PR --repo REPO --add-label needs-human` and
   `gh issue edit N --repo REPO --add-label needs-human`, with the
   tracker in place of `REPO` for a `task-issue: OWNER/TRACKER#N` marker.
   A no-issue fix has no issue, so add the label to the PR alone. Besides
   its review and its `lens/doors` status, this label is the only thing a
   lens writes.
