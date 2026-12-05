import { withChecklist, withRevision } from "./checklist.ts";
import type { GitHub, Issue } from "./github.ts";
import { compile, epicRoots, type Plan } from "./plan.ts";
import type { Labels, Policy } from "./policy.ts";
import { withSpecs, type Approval } from "./source.ts";

const specMarker = (spec: string) => `<!-- avoozl-spec:${spec} -->`;
const isSpecIssue = (i: Issue) =>
  !!i.body?.split(/\r?\n/).some((l) => /^<!-- avoozl-spec:\S+ -->$/.test(l));
const labelInfo: Record<keyof Labels, { color: string; description: string }> =
  {
    spec: { color: "1d76db", description: "A spec that Avoozl delivers" },
    paused: { color: "fbca04", description: "Pauses every task in this spec" },
  };

/**
 * GP9.2: spec issues are found by label, so one opened before the label
 * exists could be missed and opened twice. A read-only caller can't add
 * the label, so it names the writing commands that do.
 */
export function requireSpecLabel(hub: GitHub, repo: string) {
  const name = hub.labels.spec;
  if (!hub.hasLabel(repo, name))
    throw Error(
      `${repo} has no ${name} label yet. Run avoozl advance or avoozl setup to add it to the spec issues, or node scripts/label-spec-issues.ts ${repo}.`,
    );
}

function createLabel(hub: GitHub, repo: string, key: keyof Labels) {
  hub.api(`repos/${repo}/labels`, "POST", {
    name: hub.labels[key],
    ...labelInfo[key],
  });
}

/**
 * GP9.2: creates the label when it's missing and adds it to each spec
 * issue a writer opened, so no earlier spec issue is missed. Returns the
 * numbers of the issues it labeled.
 * shortcut: GitHub search returns at most 1000 issues; page by date past that.
 */
export function labelSpecIssues(hub: GitHub, repo: string): number[] {
  const name = hub.labels.spec;
  if (!hub.hasLabel(repo, name)) createLabel(hub, repo, "spec");
  const query = encodeURIComponent(
    `repo:${repo} is:issue in:body "avoozl-spec:"`,
  );
  const labeled: number[] = [];
  for (const i of hub.list<Issue>(`search/issues?q=${query}`, "items")) {
    if (!isSpecIssue(i) || i.labels.some((l) => l.name === name)) continue;
    if (i.user.login !== hub.gateApp && !hub.writer(repo, i.user.login))
      continue;
    hub.api(`repos/${repo}/issues/${i.number}/labels`, "POST", {
      labels: [name],
    });
    labeled.push(i.number);
  }
  return labeled;
}

/**
 * GP9.2: what a writing pass does in place of `requireSpecLabel`. Returns
 * whether it labeled the tracker now, which makes earlier issue lookups
 * stale.
 */
export function ensureSpecLabel(hub: GitHub, repo: string) {
  if (hub.hasLabel(repo, hub.labels.spec)) return false;
  labelSpecIssues(hub, repo);
  return true;
}

/**
 * GP9.2, GP9.5: what `avoozl setup` does. Warns about each label name
 * that already sits on issues or PRs without a spec marker, then creates
 * both labels and labels the spec issues. Returns the warnings and
 * whether it labeled spec issues now.
 * shortcut: reads the first 100 labeled issues; enough to show a clash.
 */
export function setupLabels(hub: GitHub, repo: string) {
  const warnings: string[] = [];
  for (const key of ["spec", "paused"] as const) {
    const name = hub.labels[key];
    if (!hub.hasLabel(repo, name)) {
      if (key === "paused") createLabel(hub, repo, key);
      continue;
    }
    const foreign = hub
      .api<Issue[]>(
        `repos/${repo}/issues?labels=${encodeURIComponent(name)}&state=all&per_page=100`,
      )
      .filter((i) => !isSpecIssue(i));
    if (foreign.length)
      warnings.push(
        `${repo} already uses the ${name} label on issues Avoozl didn't open, such as #${foreign[0].number}. Pick another name in labels.${key} in .github/avoozl-toolkit.json.`,
      );
  }
  return { warnings, labeled: ensureSpecLabel(hub, repo) };
}

/** A spec issue to open, as the workflow plans it from the tracker. */
export interface SpecIssue {
  repository: string;
  spec: string;
  title: string;
  body: string;
  /** The tracker policy's spec label, for the opening step. */
  label: string;
}

/** IS4: the new issue's body, with every task unticked. */
export function specIssueBody(
  plan: Plan,
  spec: string,
  tracker: string,
  approval: Approval,
) {
  return withChecklist(
    withRevision(specMarker(spec), tracker, approval),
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
      approvals = new Map<string, Approval | null>();
    const approved = (n: string) => {
      const f = folders.get(n);
      if (!approvals.has(n))
        approvals.set(n, (f && source.approval(hub, repo, p, tip, f)) ?? null);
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
        const approval = approved(spec);
        if (!approval || (plan.parents[spec] ?? []).some((n) => !approved(n)))
          continue;
        planned.set(spec, {
          repository: repo,
          spec,
          title: `Run spec ${spec}`,
          body: specIssueBody(plan, spec, repo, approval),
          label: p.labels.spec,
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
  return hub.openIssue(s.repository, s.title, s.body, [], [hub.labels.spec]);
}
