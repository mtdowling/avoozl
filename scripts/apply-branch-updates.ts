import { readFileSync } from "node:fs";
import { applyBranchUpdate, type BranchUpdate } from "../src/branch-updates.ts";
import { GitHub } from "../src/github.ts";

const updates: BranchUpdate[] = JSON.parse(
  readFileSync(process.argv[2], "utf8"),
);
const hub = new GitHub();
for (const update of updates) {
  if (
    update.repository.toLowerCase() !==
    process.env.GITHUB_REPOSITORY?.toLowerCase()
  )
    throw Error("The update must target the workflow's repository.");
  const requested = applyBranchUpdate(hub, update);
  console.log(
    `${update.repository}#${update.number}: ${requested ? "requested branch update" : "PR changed since evaluation"}.`,
  );
}
