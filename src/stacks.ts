import { execFileSync } from "node:child_process";

/** SK1.1: the step that installs `gh stack`. */
export const ghStackInstall = "gh extension install github/gh-stack";

let found: boolean | undefined;
/** SK1.1: whether `gh stack --version` succeeds here, checked once a process. */
export function ghStack() {
  if (found === undefined)
    try {
      execFileSync("gh", ["stack", "--version"], { stdio: "ignore" });
      found = true;
    } catch {
      found = false;
    }
  return found;
}
