import {
  commentClaims as claims,
  leaseRefs,
  recordedLease,
  released,
  taskText,
  type ClaimRecord,
  type ClaimRefs,
} from "./claims.ts";
import type { GitHub } from "./github.ts";
import type { Leaf } from "./plan.ts";
import type { Destination } from "./policy.ts";
import type { Journal } from "./state.ts";

/**
 * IS9: moves one epic saved before IS1 and IS5 onto its spec issues, once.
 * The pass has already read the state from the `avoozl-run/<epic>` branch
 * or the task issues (IS9.1). This copies each task's newest claim from its
 * lease refs or its task issue to a claim ref at the same generation, or
 * to a release on its state (IS9.2, IS9.3, IS5.1, IS5.3), closes the task
 * issues as not planned, and records the refs that no pass reads again
 * (IS9.4). Only IDs, generations, commits and a digest of the task text
 * reach GitHub, never the text itself.
 */
export function migrate(
  h: GitHub,
  repo: string,
  claimRefs: ClaimRefs,
  state: Journal,
  tasks: { task: Leaf; dest: Destination; specIssue?: number }[],
  now: string,
) {
  const actions: string[] = [],
    retired: string[] = [];
  const run = `avoozl-run/${state.epic}`;
  if (h.ref(repo, run)) retired.push(`${repo}:${run}`);
  for (const { task: t, dest, specIssue } of tasks) {
    const rec = state.tasks[t.id];
    const prefix = `avoozl-lease/${t.spec}/${t.key ?? t.id}/`,
      refs = leaseRefs(h, dest.repository, prefix);
    retired.push(...refs.map((r) => `${dest.repository}:${r.ref}`));
    if (!specIssue) continue;
    const attempt = rec?.attempt,
      onSpec = claims(h, repo, { specIssue, task: t.id }),
      top = onSpec.next - 1;
    // A task issue's claims count with the spec issue's, as before IS5.
    const merged = rec?.issue
        ? claims(h, repo, { specIssue, task: t.id, issue: rec.issue }).current
        : undefined,
      fromIssue =
        merged && !onSpec.posted.some((p) => p.id === merged.id)
          ? merged
          : undefined;
    const lease = refs.length
      ? recordedLease(h, dest.repository, prefix, refs[0])
      : null;
    let copy: { record: ClaimRecord; released: boolean } | undefined;
    if (fromIssue && fromIssue.generation > top)
      copy = {
        record: {
          task: t.id,
          generation: fromIssue.generation,
          session: fromIssue.session,
          attempt: fromIssue.attempt,
          start: fromIssue.start,
          text: fromIssue.text,
          login: fromIssue.login,
          branch: fromIssue.branch,
          reason: fromIssue.reassigned ? "reassigned" : undefined,
        },
        released: fromIssue.released,
      };
    if (
      lease &&
      lease.generation > Math.max(top, copy?.record.generation ?? 0)
    ) {
      // IS9.2: the lease's attempt is this task's attempt when it names it.
      const mine =
        attempt?.assignment.lease === lease.ref ? attempt : undefined;
      copy = {
        record: {
          task: t.id,
          generation: lease.generation,
          session: mine?.session,
          attempt: mine?.assignment.attempt,
          start: lease.start,
          text:
            lease.title === undefined
              ? undefined
              : taskText({ title: lease.title, acceptance: lease.acceptance }),
          login: mine?.actor,
          branch: mine?.assignment.branch,
        },
        released: lease.released,
      };
    }
    if (copy) {
      const held =
          attempt &&
          ((fromIssue && attempt.claim === fromIssue.id) ||
            (attempt.leaseSha && attempt.assignment.lease === lease?.ref)),
        record = { ...copy.record, task: t.id };
      if (copy.released) {
        const task = (state.tasks[t.id] ??= {});
        task.released = released(record, record.reason, now);
        if (held) delete task.attempt;
      } else {
        const won = claimRefs.claim(t.spec, record);
        if (held && "claim" in won) {
          attempt.claimSha = won.claim.sha;
          if (record.text) attempt.text = record.text;
          attempt.assignment.generation = record.generation;
        }
      }
      actions.push(
        `Moved the claim on ${t.id} to generation ${record.generation}${copy.released ? ", released" : ""}`,
      );
    }
    if (attempt) {
      delete attempt.claim;
      delete attempt.leaseSha;
      delete attempt.assignment.lease;
      delete attempt.assignment.issue;
    }
    // IS9.3: a task issue closes as not planned, pointing at the spec issue.
    if (rec?.issue && specIssue) {
      if (!rec.issueClosed) {
        h.api(`repos/${repo}/issues/${rec.issue}/comments`, "POST", {
          body: `Avoozl tracks this task on #${specIssue} now.`,
        });
        h.updateIssue(repo, rec.issue, {
          state: "closed",
          state_reason: "not_planned",
        });
        actions.push(`Closed task issue #${rec.issue} as not planned`);
      }
    }
    if (rec) {
      delete rec.issue;
      delete rec.issueClosed;
      delete rec.issueIntent;
    }
  }
  state.migrated = now;
  if (retired.length) state.retired = retired.sort();
  return actions;
}
