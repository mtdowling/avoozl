import { GitHub, SetupNeeded } from "./github.ts";
import { policy, repository } from "./policy.ts";
import { git } from "./source.ts";

export function checkoutRepo(root: string, requireHost = false) {
  const origin = git(root, ["remote", "get-url", "origin"]).trim(),
    name = origin.replace(
      /^(?:(?:https?|ssh|git):\/\/(?:[^/@]+@)?github\.com(?::\d+)?\/|(?:[^/@:]+@)?github\.com:)/i,
      "",
    );
  if (requireHost && name === origin) throw Error("No GitHub origin.");
  return repository(name.replace(/\/$/, "").replace(/\.git$/, ""));
}
export function trackerPolicy(hub: GitHub, repo: string) {
  const settings = hub.api<{ default_branch: string }>(`repos/${repo}`),
    file = hub.optional<{ content: string; encoding: string }>(
      `repos/${repo}/contents/.github/avoozl-toolkit.json?ref=${encodeURIComponent(settings.default_branch)}`,
    );
  if (!file) {
    if (!hub.ref(repo, settings.default_branch))
      throw Error(
        `Could not read the default branch ${repo}:${settings.default_branch}. Check the branch and your GitHub access.`,
      );
    throw new SetupNeeded(
      "tracker-policy",
      `${repo} needs a one-time setup PR on ${settings.default_branch} to choose the checks and reviews for task PRs. If your team keeps specs in another repo, tell your chat which one.`,
    );
  }
  if (file.encoding !== "base64")
    throw Error("Unrecognized policy file encoding.");
  return policy({
    specsBranch: settings.default_branch,
    ...JSON.parse(Buffer.from(file.content, "base64").toString("utf8")),
  });
}
