import { withChecklist } from "./checklist.ts";
import { specLabel, type GitHub, type Issue } from "./github.ts";
import { compile, epicRoots, type Plan } from "./plan.ts";
import type { Policy } from "./policy.ts";
import { withSpecs } from "./source.ts";

export const specMarker = (spec: string) => `<!-- avoozl-spec:${spec} -->`;

/**
 * GP9.2: spec issues are found by label, so one opened before the label
 * exists could be missed and opened twice.
 */
export function requireSpecLabel(hub: GitHub, repo: string) {
  if (!hub.hasLabel(repo, specLabel))
    throw Error(
      `Label ${repo}'s spec issues ${specLabel} first: node scripts/label-spec-issues.ts ${repo}`,
    );
}

/** A spec issue to open, as the workflow plans it from the tracker. */
export interface SpecIssue {
  repository: string;
  spec: string;
  title: string;
  body: string;
}

/** IS4: the new issue's body, with every task unticked. */
export function specIssueBody(plan: Plan, spec: string, sha: string) {
  return withChecklist(
    `${specMarker(spec)}\n\nApproved revision ${sha}.`,
    plan.tasks
      .filter((t) => t.spec === spec && !t.linked)
      .map((t) => ({ id: t.key ?? t.id, title: t.title, done: false })),
  );
}

/** Whether the labeled list holds a trusted issue with `spec`'s marker. */
function listed(hub: GitHub, issues: Issue[], repo: string, spec: string) {
  const marker = specMarker(spec);
  return issues.some(
    (i) =>
      i.body?.split(/\r?\n/).includes(marker) &&
      (i.user.login === hub.gateApp || hub.writer(repo, i.user.login)),
  );
}

/**
 * GP9.2: the spec issues an approved spec with an unticked task lacks, as
 * the pass would open them. Reads the tracker's default branch.
 */
export function plannedSpecIssues(
  root: string,
  repo: string,
  p: Policy,
  hub: GitHub,
): SpecIssue[] {
  if (!p.workflowSpecIssues) return [];
  requireSpecLabel(hub, repo);
  const issues = hub.specIssues(repo),
    planned = new Map<string, SpecIssue>();
  withSpecs(root, repo, p, hub, (source, tip, folders) => {
    const all = [...folders.values()],
      approvals = new Map<string, string | null>();
    const approved = (n: string) => {
      const f = folders.get(n);
      if (!approvals.has(n))
        approvals.set(
          n,
          (f && source.approval(hub, repo, p, tip, f)?.sha) ?? null,
        );
      return approvals.get(n);
    };
    for (const name of epicRoots(all)) {
      const plan = compile(name, all);
      if (plan.diagnostics.length) continue;
      for (const spec of plan.specs) {
        if (
          planned.has(spec) ||
          !plan.tasks.some((t) => t.spec === spec && !t.linked && !t.checked) ||
          listed(hub, issues, repo, spec)
        )
          continue;
        const sha = approved(spec);
        if (!sha || (plan.parents[spec] ?? []).some((n) => !approved(n)))
          continue;
        planned.set(spec, {
          repository: repo,
          spec,
          title: `Run spec ${spec}`,
          body: specIssueBody(plan, spec, sha),
        });
      }
    }
  });
  return [...planned.values()];
}

/** Opens `s` unless the labeled list now holds its issue. */
export function openSpecIssue(hub: GitHub, s: SpecIssue) {
  if (listed(hub, hub.specIssues(s.repository), s.repository, s.spec))
    return undefined;
  return hub.openIssue(s.repository, s.title, s.body, [], [specLabel]);
}
