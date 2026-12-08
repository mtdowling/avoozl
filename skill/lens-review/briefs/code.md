# Code lens

Try to break the PR at `HEAD`. Assume it has a bug and look for it. Pass
when you can't find a real one.

Review the diff `git diff origin/BASE...HEAD`. For a stacked PR, `BASE` is
its base branch, the lower PR's branch, not `main`.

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
- For a no-issue fix, whose body has `<!-- no-issue-fix -->`, check each
  part of the bar in [rules.md](../../rules.md#no-issue-fixes): one area,
  only two-way doors, no spec task covering it, and at most 200 changed
  lines (`gh pr view PR --repo REPO --json additions,deletions`). Each
  part it fails is a real finding.

Read the code the change touches, not only the diff. With
`LENS_CHECKS: run`, run the checks AGENTS.md names, on this machine's OS.
With `ci`, read the head's CI results instead, as the skill's step 1
says. Write a throwaway test outside the checkout when it settles a
doubt. For a PR that changes only docs or skills, check that every link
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
an acceptance line still unmet, or a regression: behavior that works at
`origin/BASE` and breaks at `HEAD`, shown with the same evidence as any
finding. A regression fails the head on any round, even in code no
recent push touched. List any other new finding under **Minor**.
