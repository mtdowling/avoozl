import fs from "node:fs";
import path from "node:path";
import type { Diagnostic, Plan } from "./plan.ts";
import { branchTemplate } from "./adopt.ts";
import { isBranch, type Destination } from "./policy.ts";

/**
 * IS8.1 / IS8.3: the task branch a destination's `branch` template names
 * for a task claimed by `login`. The default is `avoozl/{spec}/{task}`.
 */
export function branchName(
  d: Pick<Destination, "branch">,
  spec: string,
  task: string,
  login: string,
) {
  const names: Record<string, string> = { spec, task, login };
  return branchTemplate(d).replace(
    /\{(spec|task|login)\}/g,
    (_, k: string) => names[k],
  );
}

const toolkit = ".github/avoozl-toolkit.json";
/**
 * IS8.2 / IS8.4: a `claim.invalid-id` diagnostic for each destination whose
 * `branch` template has no `{task}` or names a branch Git rejects for one of
 * the plan's worker tasks. Reads the checkout's toolkit policy, if any.
 */
export function branchDiagnostics(root: string, plan: Plan): Diagnostic[] {
  let repositories: Record<string, { branch?: unknown }>;
  try {
    repositories =
      JSON.parse(fs.readFileSync(path.join(root, toolkit), "utf8"))
        .repositories ?? {};
  } catch {
    return []; // Commands that load the policy report a missing or bad one.
  }
  const keys = Object.keys(repositories),
    found: Diagnostic[] = [];
  for (const key of keys) {
    const template = repositories[key]?.branch;
    if (template === undefined) continue;
    const at = (message: string) =>
      found.push({
        spec: plan.name,
        file: toolkit,
        line: 1,
        code: "claim.invalid-id",
        message,
      });
    if (typeof template !== "string" || !template.includes("{task}")) {
      at(
        `Give ${key}'s branch template {task}, so each branch names one task.`,
      );
      continue;
    }
    const bad = plan.tasks
      .filter(
        (t) =>
          !t.manual &&
          !t.linked &&
          (t.repo ?? (keys.length === 1 ? key : null)) === key,
      )
      .map((t) =>
        branchName({ branch: template }, t.spec, t.key ?? t.id, "login"),
      )
      .find((name) => !isBranch(name));
    if (bad)
      at(
        `${key}'s branch template ${template} names ${bad}, which Git rejects.`,
      );
  }
  return found;
}
