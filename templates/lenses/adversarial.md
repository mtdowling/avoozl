# Adversarial lens

Try to break the PR at the entry's `head`. Assume it has a bug and look
for it. Pass when you can't find a real one.

## Look for

- For each acceptance line, a concrete case where the head doesn't meet
  it: an input, a state or a sequence of calls.
- Behavior that breaks: a caller the change missed, an error path that
  loses data, a branch that returns the wrong result, a platform
  difference such as Windows paths or line endings.
- Missing or weak tests that would let a bug through: a test that passes
  on the old code, asserts too little, or never reaches the new branch.
- Edge cases the code mishandles: empty, missing or duplicate input,
  limits, ordering, retries, concurrent passes and stale heads.

Read the code the change touches, not only the diff. Run the tests, and
write a throwaway test or command outside the checkout when it settles a
doubt.

## Fail only on a real finding

A real finding is one of these, each with evidence:

1. An acceptance line the head doesn't meet, with the case that shows it.
2. A bug you can reproduce, with `file:line` and a failing input or
   command.
3. A test gap that would let a bug land, with `file:line` and the test
   that would fail on a broken change but passes here.

Style, naming, formatting, wording and taste are never a finding. Don't
fail a head for a choice you would have made differently, for code you
would have organized another way, or for a risk you can't show. With no
real finding, report `approve`.

When the entry lists earlier verdicts, fail the head only on an earlier
finding still present, a real finding in code changed since the newest
earlier head, or an acceptance line still unmet. List any other new
finding under **Minor**.

## Write the verdict

Start the body with one line per acceptance line, as the epic skill
says: `1. pass`, or `2. fail: <the case>`. List each real finding under
**Findings** with its evidence. Put anything smaller under one short
**Minor** list at the end. Minor items never cause `changes`.
