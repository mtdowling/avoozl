import type { Context } from "./pass.ts";
import type { Attempt } from "./state.ts";

export function authorize(c: Context) {
  if (c.worker && c.session)
    throw Error("Choose a local session or an external runner.");
  if (c.session && !c.worker && !c.scheduled) {
    if (!c.hub.writer(c.repo, c.login))
      throw Error(
        `GitHub write access to ${c.repo} is required to claim work.`,
      );
  } else if (
    !c.policy.runner ||
    c.login.toLowerCase() !== c.policy.runner.toLowerCase()
  ) {
    throw Error("Managed operations require the configured runner identity.");
  }
}

export function owns(c: Context, attempt: Attempt) {
  return (
    attempt.host === "local" &&
    !!c.session &&
    attempt.session === c.session &&
    (attempt.actor ?? c.policy.runner).toLowerCase() === c.login.toLowerCase()
  );
}
