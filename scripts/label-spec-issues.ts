import { GitHub, specLabel, type Issue } from "../src/github.ts";
import { repository } from "../src/policy.ts";

// GP9.2: Avoozl finds spec issues by label. Run this once per tracker,
// before upgrading, to create the label and add it to every spec issue
// a writer opened.
// shortcut: GitHub search returns at most 1000 issues; page by date past that.
const repo = repository(process.argv[2] ?? "");
const hub = new GitHub();
if (!hub.hasLabel(repo, specLabel))
  hub.api(`repos/${repo}/labels`, "POST", {
    name: specLabel,
    color: "1d76db",
    description: "Avoozl spec issue",
  });
const query = encodeURIComponent(
  `repo:${repo} is:issue in:body "avoozl-spec:"`,
);
const found = hub.list<Issue>(`search/issues?q=${query}`, "items");
for (const i of found) {
  const spec = i.body
    ?.split(/\r?\n/)
    .some((l) => /^<!-- avoozl-spec:\S+ -->$/.test(l));
  if (!spec || i.labels.some((l) => l.name === specLabel)) continue;
  if (!hub.writer(repo, i.user.login)) continue;
  hub.api(`repos/${repo}/issues/${i.number}/labels`, "POST", {
    labels: [specLabel],
  });
  console.log(`Labeled #${i.number}.`);
}
