import { GitHub } from "../src/github.ts";
import { repository } from "../src/policy.ts";
import { labelSpecIssues } from "../src/spec-issues.ts";
import { trackerPolicy } from "../src/tracker.ts";

// GP9.2: Avoozl finds spec issues by label. A writing pass adds it on its
// own; run this to label a tracker before then, such as from a read-only
// session's checkout.
const repo = repository(process.argv[2] ?? ""),
  hub = new GitHub();
hub.labels = trackerPolicy(hub, repo).labels;
for (const n of labelSpecIssues(hub, repo)) console.log(`Labeled #${n}.`);
