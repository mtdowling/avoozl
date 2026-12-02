# Measure and fix repeated build work

During an epic watch, look for expensive work that repeats even when every
check passes. For example, editing a compiler frontend may rebuild its C
dependencies on every PR.

## Find and price the repeated work

1. On a newly completed build check, inspect its job or step timings. Start
   with the longest build step and compare it with a second distinct run of
   the same job, runner class, target and build mode. Use earlier PRs or the
   next completed build. Inspect logs when the recurring cost matters to
   the epic. Reuse findings for a run you already inspected.
   `rows[].checks[].runs` links successful required checks on an open PR.
   After landing, use `rows[].artifact.checks[].runs`. For status-only CI
   or an older receipt, use the PR's checks page. For local builds, use the
   worker's timed commands. Keep local results labeled as local.
2. Check what actually ran. For C dependencies, inspect compiler
   invocations or cache hit/miss counts, changes to sources and generated
   headers, dependency versions, flags, target and toolchain. Check the
   workflow for a clean build, a fresh runner, or a cache key that changes
   with every commit. Two slow jobs or a repeated step name alone only
   establish a lead. If logs are unavailable, identify the missing
   observation and keep the epic moving.
3. Test the proposed change in a disposable build directory when possible.
   Time comparable builds with and without it on the same input change.
   Include cache restore and save in the elapsed time. Keep one cold build
   and change an input that must invalidate the cache. Compare outputs or
   run the compiler's tests in both cases. Keep private logs in their
   original location and share links only with people who have access.
4. State the sample size and typical net time saved per eligible build.
   Project runner minutes only over the observed eligible build frequency,
   accounting for cold misses. For example, six minutes saved on each of
   eight eligible builds a week saves 48 runner minutes a week. A parallel
   test job that finishes later can leave PR wall time unchanged. Estimate
   the effect on merge time from the jobs on the critical path. If all you
   have is the old timing, give it as an upper bound and offer a benchmark.
   Say which costs or timings you still need to measure.
5. Bring the user one decision with the cause, evidence links, proposed
   change, estimated savings and correctness check. For example, "The
   last three frontend-only edits rebuilt the same C objects. Reusing them
   saved about 4 minutes per warm build in my test. CI cache transfer time
   is still unknown. Want me to land this fix if CI confirms the saving?"
   Check for an existing fix first. Remember a declined or pending offer
   in the watch and continue the original epic. Reopen a declined proposal
   only if the user asks or materially different evidence changes its value.

## Land the accepted fix

1. Treat a clear "yes" to that offer as delegation to land the named fix.
   If an approved task already covers it, use its claim and PR. Otherwise
   find or draft a separate one-task spec in the tracker with a stable task
   ID. Include the affected job, baseline, agreed timing target, cold-build
   and invalidation checks. Link the evidence and original epic. Validate
   and open the spec PR using **Draft a spec** in the driver skill.
2. Carry the spec PR through the tracker's normal reviews and merge.
   Merge it when permitted. If an independent review or human merge is
   due, link the PR and name the person who can act. Wait for the merged
   spec before claiming or implementing the change. On resume, find the
   existing spec, claim and PR and respect their current holder.
3. Drive the approved task with `advance` on its own epic. Have the worker
   implement the change, repeat the benchmark and attach its evidence to
   the implementation PR. Keep the PR in draft until it meets the agreed
   target and correctness checks. If it misses, investigate on that PR.
   If the change cannot deliver the promised benefit, bring the evidence
   back to the user before landing. Keep unrelated work moving.
4. For automatic landing, carry `--land TASK` in the owning laptop session.
   Preserve required checks, independent reviews and human merge policy.
   For a hosted driver, surface genuine decisions through its normal
   channel. Follow the PR through merge and read the verified `artifact`.
   Report the spec and fix PRs, merge commit, predicted and measured
   savings, and sample count. If representative post-merge builds are
   pending, say so and check the next comparable run during the watch.
