import type { Destination } from "./policy.ts";

/** IS8.1: the branch template a destination names, or the default. */
export const branchTemplate = (d: Pick<Destination, "branch">) =>
  d.branch ?? "avoozl/{spec}/{task}";

const login = "[A-Za-z\\d](?:[A-Za-z\\d-]{0,38})";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * IS6.1 / D4: whether `ref` is the task's branch under the template for
 * some login. A template without `{login}` matches one name.
 */
export function taskBranch(
  template: string,
  spec: string,
  task: string,
  ref: string,
) {
  return branchPattern(template, spec, escape(task)).test(ref);
}
/** Whether `ref` is under the template for `spec` with any task name. */
export const specBranch = (template: string, spec: string, ref: string) =>
  branchPattern(template, spec, ".+").test(ref);
/** MQ11.5: whether `ref` is under the template for any spec and task. */
export const anyTaskBranch = (template: string, ref: string) =>
  branchPattern(template, undefined, ".+").test(ref);
function branchPattern(
  template: string,
  spec: string | undefined,
  task: string,
) {
  const pattern = template
    .split(/(\{spec\}|\{task\}|\{login\})/)
    .map((part) =>
      part === "{spec}"
        ? spec === undefined
          ? ".+"
          : escape(spec)
        : part === "{task}"
          ? task
          : part === "{login}"
            ? login
            : escape(part),
    )
    .join("");
  return new RegExp(`^${pattern}$`);
}

const keyword = "(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)";
/**
 * IS6.7: the spec issues in `tracker` that a PR body in `repo` would close
 * on merge, by GitHub's closing keywords.
 */
export function closedIssues(
  body: string | null | undefined,
  repo: string,
  tracker: string,
  issues: number[],
) {
  const found = new Set<number>(),
    ref = new RegExp(
      `\\b${keyword}:?\\s+(?:https://github\\.com/([\\w.-]+/[\\w.-]+)/issues/|([\\w.-]+/[\\w.-]+)?#)(\\d+)\\b`,
      "gi",
    );
  for (const m of (body ?? "").matchAll(ref)) {
    const named = m[1] ?? m[2] ?? repo,
      n = Number(m[3]);
    if (named.toLowerCase() === tracker.toLowerCase() && issues.includes(n))
      found.add(n);
  }
  return [...found].sort((a, b) => a - b);
}
