import { readFileSync } from "node:fs";
import { GitHub } from "../src/github.ts";
import { openSpecIssue, type SpecIssue } from "../src/spec-issues.ts";

// GP9.2: opens the spec issues `avoozl event --plan-issues` planned.
const planned: SpecIssue[] = JSON.parse(readFileSync(process.argv[2], "utf8"));
const hub = new GitHub();
hub.gateApp = process.env.AVOOZL_LOGIN || undefined;
for (const issue of planned) {
  if (
    issue.repository.toLowerCase() !==
    process.env.GITHUB_REPOSITORY?.toLowerCase()
  )
    throw Error("The spec issue must open in the workflow's repository.");
  // The plan carries the tracker policy's spec label.
  hub.labels = { ...hub.labels, spec: issue.label };
  const opened = openSpecIssue(hub, issue);
  console.log(
    opened
      ? `Opened spec issue #${opened.number} for ${issue.spec}.`
      : `${issue.spec} already has a spec issue.`,
  );
}
