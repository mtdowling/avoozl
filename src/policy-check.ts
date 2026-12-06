import type { GitHub } from "./github.ts";
import { GATE } from "./gate.ts";
import {
  lensCheck,
  requiredChecks,
  type Destination,
  type Policy,
} from "./policy.ts";
import { reports, triggers } from "./workflows.ts";

/** What `checkPolicy` finds wrong with a tracker's policy on GitHub. */
export interface PolicyFindings {
  /** Problems that stop every automatic task PR from landing or verifying. */
  problems: string[];
  /** Gaps that let a landing go unverified until someone acts. */
  warnings: string[];
  /** Defaults that don't apply to a destination, such as early start. */
  notes: string[];
}

interface MergeSettings {
  allow_merge_commit?: boolean;
  allow_squash_merge?: boolean;
  allow_rebase_merge?: boolean;
}

const methodSetting = {
  merge: "allow_merge_commit",
  squash: "allow_squash_merge",
  rebase: "allow_rebase_merge",
} as const;

/** Each destination with its methods and the most reviews a task override asks. */
function destinations(p: Policy) {
  const seen = new Map<string, Destination & { methods: Set<string> }>();
  for (const d of [
    ...Object.values(p.repositories),
    ...Object.values(p.integrations ?? {}),
  ]) {
    const key = `${d.repository.toLowerCase()}:${d.base}`;
    const entry = seen.get(key) ?? { ...d, methods: new Set<string>() };
    entry.methods.add(d.method);
    // A task override can land automatically on a human destination.
    entry.landing =
      entry.landing === "auto" ||
      d.landing === "auto" ||
      Object.values(p.tasks).some((t) => t.landing === "auto")
        ? "auto"
        : "human";
    entry.reviews = Math.max(
      entry.reviews,
      d.reviews,
      ...Object.values(p.tasks).map((t) => t.reviews ?? 0),
    );
    seen.set(key, entry);
  }
  return [...seen.values()];
}

/** The logins with write access to `repo`, or null when GitHub won't list them. */
function writers(hub: GitHub, repo: string) {
  try {
    return hub
      .list<{ login: string }>(
        `repos/${repo}/collaborators?permission=push&affiliation=all`,
      )
      .map((u) => u.login.toLowerCase());
  } catch {
    return null;
  }
}

/**
 * The status checks `base`'s rulesets and classic protection require, and
 * whether its rules hold a `merge_queue` rule.
 */
function enforced(hub: GitHub, repo: string, base: string) {
  const required = new Set<string>();
  const rules =
    hub.optional<
      {
        type: string;
        parameters?: { required_status_checks?: { context: string }[] };
      }[]
    >(`repos/${repo}/rules/branches/${encodeURIComponent(base)}`) ?? [];
  const queue = rules.some((r) => r.type === "merge_queue");
  for (const r of rules)
    if (r.type === "required_status_checks")
      for (const c of r.parameters?.required_status_checks ?? [])
        required.add(c.context);
  try {
    const classic = hub.optional<{ contexts?: string[] }>(
      `repos/${repo}/branches/${encodeURIComponent(base)}/protection/required_status_checks`,
    );
    for (const c of classic?.contexts ?? []) required.add(c);
  } catch {
    // Reading classic protection needs admin access; rulesets still count.
  }
  return { required, queue };
}

/**
 * MQ1.4: one note for each active workflow on `base` that reports one of
 * `checks` and has no `merge_group` trigger, so the queue never gets it.
 */
function unqueued(hub: GitHub, repo: string, base: string, checks: string[]) {
  const notes: string[] = [];
  const workflows = hub.list<{ path: string; state: string }>(
    `repos/${repo}/actions/workflows`,
    "workflows",
  );
  for (const w of workflows) {
    if (w.state !== "active") continue;
    const yaml = hub.file(repo, w.path, base);
    if (yaml === null || "merge_group" in triggers(yaml)) continue;
    const missed = checks.filter((c) => reports(yaml, c));
    if (missed.length)
      notes.push(
        `${repo}'s ${w.path} reports ${missed.map((c) => `\`${c}\``).join(", ")}, required on ${base}'s merge queue, and has no merge_group trigger. Add merge_group with types [checks_requested] so the queue gets ${missed.length === 1 ? "it" : "them"}.`,
      );
  }
  return notes;
}

/**
 * Checks the tracker policy against each destination's GitHub settings:
 * its allowed merge methods, whether anyone but the task PRs' author can
 * approve them, and whether its base requires the policy's checks.
 * `author` is the login that opens task PRs.
 */
export function checkPolicy(
  hub: GitHub,
  p: Policy,
  author: string,
): PolicyFindings {
  const problems: string[] = [],
    warnings: string[] = [],
    notes: string[] = [];
  const opener = (p.runner || author).toLowerCase();
  for (const d of destinations(p)) {
    const where = `${d.repository}:${d.base}`;
    // A person's merge accepts a human-landing PR, so these only warn there.
    const blocking = d.landing === "auto" ? problems : warnings;
    const settings = hub.api<MergeSettings>(`repos/${d.repository}`);
    const allowed = (
      Object.keys(methodSetting) as (keyof typeof methodSetting)[]
    ).filter((m) => settings[methodSetting[m]] !== false);
    for (const m of d.methods)
      if (!allowed.includes(m as keyof typeof methodSetting))
        blocking.push(
          `${d.repository} doesn't allow ${m} merges, which the policy's method names for ${where}. Set method to ${allowed.join(" or ") || "a method the repository allows"}.`,
        );
    // ES1.1-ES1.2: early start is on by default only where PRs squash.
    const unsquashed = [...d.methods].filter((m) => m !== "squash");
    if (unsquashed.length)
      notes.push(
        `Early start is off for ${where} because its task PRs land with ${unsquashed.join(" or ")}. Set method to squash to let a task start on its prerequisite's PR.`,
      );
    if (d.reviews > 0) {
      const named = d.reviewers.map((r) => r.toLowerCase());
      const all = writers(hub, d.repository);
      const approvers = (
        named.length
          ? named.filter((r) => all === null || all.includes(r))
          : (all ?? [])
      ).filter((login) => login !== opener);
      if ((named.length || all !== null) && approvers.length < d.reviews)
        blocking.push(
          `${where} requires ${d.reviews} approval${d.reviews === 1 ? "" : "s"} from a writer other than ${opener}, who opens its task PRs, and ${approvers.length ? `only ${approvers.join(", ")} can approve` : "no one else can"}. Set reviews to ${approvers.length}, or give another reviewer write access.`,
        );
    }
    const { required, queue } = enforced(hub, d.repository, d.base);
    if (queue)
      notes.push(
        ...unqueued(hub, d.repository, d.base, [
          ...new Set([...required, ...d.checks]),
        ]),
      );
    // A required gate folds the lens statuses into its own.
    const folded = new Set(
      required.has(GATE) ? (d.lenses ?? []).map(lensCheck) : [],
    );
    const loose = requiredChecks(d).filter(
      (c) => !required.has(c) && !folded.has(c),
    );
    if (loose.length)
      warnings.push(
        `${where} doesn't require ${loose.map((c) => `\`${c}\``).join(", ")}, so a PR can merge before ${loose.length === 1 ? "it passes" : "they pass"}. Avoozl then verifies the landing from the landed commit's checks. Require ${loose.length === 1 ? "it" : "them"} in a ruleset on ${d.base}.`,
      );
  }
  return { problems, warnings, notes };
}
