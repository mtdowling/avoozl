---
name: lens-review
description: Review one PR, or one local spec file, as a lens in a fresh
  context. The design lens checks a spec and its issue graph. The code lens
  tries to break a task PR. Posts one COMMENT review with a marker, from
  which GitHub Actions posts the lens status.
---

# Review a PR as a lens

A lens reviews work it did not write. Run this skill in a fresh session or
subagent, never in the session that wrote the PR.

```sh
gh pr view 42 --repo mtdowling/avoozl --json headRefOid,headRefName,baseRefName,files,body
```

Inputs: `REPO`, the PR number `PR` and the lens, `design` or `code`. Read
`HEAD` (`headRefOid`), `HEAD_BRANCH` (`headRefName`) and `BASE`
(`baseRefName`) from that command. Pick `design` when the PR changes a
design doc under `design/` or a Kiro spec under `.kiro/specs/`, and `code`
for any other file. A PR that changes both gets both lenses, in two
separate runs.

A lens never posts a `lens/*` status. It posts one COMMENT review that
ends with a marker. The `Minimal` workflow
(`.github/workflows/minimal.yml`) reads the marker and posts
`lens/design` or `lens/code` on the head, linked to the review.

## Steps

1. Review `HEAD` only. Check out a private worktree at it, outside every
   other session's worktree:
   `git fetch origin HEAD_BRANCH && git worktree add --detach /tmp/lens-PR HEAD`.
   To run checks there, run `npm ci`, or link `node_modules` from a
   checkout that has it.
2. Read what the PR must meet. For `code`, that is the task issue named in
   the body marker `<!-- task-issue: N -->`: its acceptance list and each
   comment on it without the `<!-- minimal-agent -->` marker, which is a
   person steering the task. For `design`, it is the rules below.
3. Review, as the lens section below says.
4. Write the review body to a file. Start with one line per acceptance
   line or rule, `1. pass` or `2. fail: <the case>`. List each real
   finding under **Findings** with its evidence. Put smaller notes under
   **Minor**. End with the two markers on their own lines:

```markdown
<!-- minimal-agent -->
<!-- lens:code head:0123456789abcdef0123456789abcdef01234567 verdict:pass -->
```

   The verdict is `pass` with no real finding and `fail` with one or
   more. The head is the full 40-character SHA you reviewed.
5. Read the PR's head again. When it is still `HEAD`, post the body as a
   COMMENT review at once:

```sh
gh pr review PR --repo REPO --comment --body-file review.md
```

   `gh pr review` posts on the PR's current head, so the second read is
   the guard. When the head moved, post nothing and review the new head.
   The workflow ignores a review whose commit isn't the marker's head.
   Don't post with `gh api ... -F body=@FILE`: Kiro Crew's safety policy
   refuses that shape.
6. Delete any `node_modules` link you made, then remove the worktree with
   `git worktree remove /tmp/lens-PR`.
7. Return the review URL and the verdict to the caller. Read the URL with
   `gh api "repos/REPO/pulls/PR/reviews?per_page=100" --jq '.[-1].html_url'`.

## Run on a local spec file

To check a spec before it has a PR, or to score probes, run the design
lens on a path, such as `design/probe.md` or `.kiro/specs/probe/`. Skip
the graph rules that need a PR comment, post nothing, and print the review
body with the marker `<!-- lens:design head:local verdict:pass -->` or
`verdict:fail`.

## The design lens

Read the spec at the head, the spec-to-issues skill
(`skill/spec-to-issues/SKILL.md`) and the newest graph comment on the PR,
the one starting `<!-- spec-to-issues graph -->`. Fail on each of these:

- Coverage. A design doc: each requirement under `## Requirements` (such
  as `R2`, or `R2.1` when it lists criteria) is cited by a task title or
  clearly met by a task's acceptance. A Kiro spec: each acceptance
  criterion in `requirements.md` (`N.M`, item M under
  `#### Acceptance Criteria` in `### Requirement N`) is cited by some
  `_Requirements:_` or `**Validates:**` line. Name each uncovered one.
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
  otherwise, so prose that implies parallel work also needs the line.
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
- On a revision: a task that is closed on GitHub and whose text changed
  must appear in the comment's `Changes` list, since its issue stays
  closed. Check with
  `gh issue list --repo REPO --label spec:SPEC --state closed --json number,title`.

A design choice you would make differently is never a finding. Say it
under **Minor**.

## The code lens

Try to break the PR at `HEAD`. Assume it has a bug and look for it. Pass
when you can't find a real one.

- For each acceptance line, look for a concrete case where the head
  doesn't meet it: an input, a state or a sequence of calls.
- Look for behavior that breaks: a caller the change missed, an error
  path that loses data, a branch that returns the wrong result, a
  platform difference such as Windows paths or line endings.
- Look for missing or weak tests that would let a bug through: a test
  that passes on the old code, asserts too little or never reaches the
  new branch.
- Look for edge cases: empty, missing or duplicate input, limits,
  ordering, retries and concurrent runs.
- Check that the PR changes only what its task needs, and that files the
  task deletes have no remaining importer, doc link or workflow step.

Read the code the change touches, not only the diff. Run the checks the
`Test Avoozl` workflow (`.github/workflows/test.yml`) runs, on this
machine's OS. Write a throwaway test outside the checkout when it settles
a doubt. For a PR that changes only docs or skills, check that every link
resolves, every command and path it names exists or works as written,
and every rule agrees with the files it describes.

A real finding is one of these, each with evidence:

1. An acceptance line the head doesn't meet, with the case that shows it.
2. A bug you can reproduce, with `file:line` and a failing input or
   command.
3. A test gap that would let a bug land, with `file:line` and the test
   that would fail on a broken change but passes here.

Style, naming, wording and taste are never a finding. When the PR has
earlier lens reviews, fail the head only on an earlier finding still
present, a real finding in code changed since the newest reviewed head,
or an acceptance line still unmet. List any other new finding under
**Minor**.
