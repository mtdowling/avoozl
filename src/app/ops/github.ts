// Operations of one feature: name, class, MCP policy and handler.
import { repositoryGitHubRemote } from "../git/git.ts";
import {
  branchReviewRule,
  ruleBranch,
  seenCheckNames,
} from "../github/github-branch-rules.ts";
import {
  normalizeGitHubPolicy,
  policySection,
  readGitHubPolicyOrNull,
  requireDefaultBranches,
} from "../github/github-policy.ts";
import {
  configureGitHubRepository,
  type SetupInput,
  machineIdentity,
} from "../github/github-sync.ts";
import { assertPersonSetsEarlyReview } from "../landing/landing-config.ts";
import { fail } from "../store/store.ts";
import { routed, audited, destructive } from "../api/operation-policy.ts";
import type { OperationCall, Operations } from "../api/operations.ts";

export const entries = [
  // Settings view (§8): the GitHub policy in `.avoozl.json`. Creates no
  // GitHub object. With a
  // GitHub client, a validate or save also reads each repository's default
  // branch, because GitHub closes issues only from merges into it (R16.5).
  {
    name: "github.settings.get",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, {}: OperationCall) {
      return this.githubSettings();
    },
  },
  // A repository's label names (Edit labels on the GitHub pages). Read
  // only.
  {
    name: "github.repository.labels",
    class: "observe",
    github: "check-in",
    policy: routed,
    async handler(this: Operations, { input }: OperationCall) {
      const repository = input.repository;
      if (
        typeof repository !== "string" ||
        !/^[\w.-]+\/[\w.-]+$/.test(repository)
      )
        fail("Name one repository as owner/repository.");
      if (!this.github?.available?.())
        return { repository, labels: null, error: "GitHub is not signed in." };
      try {
        const labels = await this.github.listLabels<{ name: string }>(
          repository,
        );
        return {
          repository,
          labels: labels
            .map((label) => label.name)
            .sort((a, b) => a.localeCompare(b)),
          error: null,
        };
      } catch (error) {
        return {
          repository,
          labels: null,
          error: `GitHub could not be read: ${(error as Error).message}`,
        };
      }
    },
  },
  // Read only: a repository's base-branch review rule and the check names
  // GitHub shows for it, for the Settings Reviews and Checks tabs.
  {
    name: "github.repository.inspect",
    class: "observe",
    github: "rules-read",
    policy: routed,
    async handler(this: Operations, { input }: OperationCall) {
      const repository = input.repository;
      if (
        typeof repository !== "string" ||
        !/^[\w.-]+\/[\w.-]+$/.test(repository)
      )
        fail("Name one repository as owner/repository.");
      const signedIn = this.github?.signedIn
        ? await this.github.signedIn(repository)
        : this.github?.available?.();
      if (!signedIn)
        return {
          repository,
          branch: null,
          reviewRule: null,
          checks: null,
          error:
            "GitHub is not signed in for Avoozl (run `gh auth login`, or set AVOOZL_GITHUB_TOKEN), so its rules and checks cannot be read.",
        };
      try {
        const branch = await ruleBranch(this.github, repository, {
          baseBranch:
            typeof input.baseBranch === "string"
              ? input.baseBranch || null
              : null,
        });
        if (!branch) throw Error(`${repository} has no base branch to read.`);
        // Each part stands alone: a review rule GitHub refuses to show must
        // not hide the check names, or the other way round.
        const [reviewRule, checks] = await Promise.allSettled([
          branchReviewRule(this.github, repository, branch),
          seenCheckNames(this.github, repository, branch),
        ]);
        const why = (part: PromiseSettledResult<unknown>) =>
          part.status === "rejected"
            ? `GitHub could not be read: ${part.reason?.message || part.reason}`
            : null;
        return {
          repository,
          branch,
          reviewRule:
            reviewRule.status === "fulfilled" ? reviewRule.value : null,
          checks: checks.status === "fulfilled" ? checks.value : null,
          error: why(reviewRule) && why(checks) ? why(checks) : null,
          reviewError: why(reviewRule),
          checksError: why(checks),
        };
      } catch (error) {
        return {
          repository,
          branch: null,
          reviewRule: null,
          checks: null,
          error: `GitHub could not be read: ${(error as Error).message}`,
        };
      }
    },
  },

  {
    name: "github.settings.validate",
    class: "observe",
    github: "check-in",
    policy: routed,
    async handler(this: Operations, { input }: OperationCall) {
      try {
        const policy = normalizeGitHubPolicy(policySection(input.github));
        if (this.github?.available?.())
          await requireDefaultBranches(policy, this.github);
        return { valid: true, error: null, policy };
      } catch (error) {
        return { valid: false, error: (error as Error).message, policy: null };
      }
    },
  },
  // A person's Allow for high-risk GitHub steps (plugin-credentials §D7):
  // each step's job, target and the hash of the permissions the confirm
  // showed. Returns grant ids that the apply sends back; each serves one
  // step once, within 10 minutes, in this process.
  {
    name: "github.job.confirm",
    class: "protect",
    github: null,
    policy: destructive,
    handler(this: Operations, { input, context }: OperationCall) {
      if (!Array.isArray(input.steps) || !input.steps.length)
        fail("Name the steps to allow.");
      const grants = this.grants.allow(
        input.steps.map(({ job, target, permissionsHash }) => ({
          job: String(job),
          target: String(target),
          permissionsHash: String(permissionsHash),
        })),
      );
      return { grants: grants.map((grant) => grant.id), expiresIn: 600 };
    },
  },

  {
    name: "github.settings.update",
    class: "protect",
    github: "check-in",
    policy: audited,
    async handler(this: Operations, { input, context }: OperationCall) {
      const policy = normalizeGitHubPolicy(policySection(input.github)),
        before = readGitHubPolicyOrNull(this.workspaceRoot);
      for (const [id, entry] of Object.entries(policy.repositories))
        if (
          entry.landing.earlyReview !==
          (before?.repositories[id]?.landing.earlyReview ?? null)
        )
          assertPersonSetsEarlyReview(context);
      if (this.github?.available?.())
        await requireDefaultBranches(policy, this.github);
      this.settingsFile().updateGitHubSettings(input);
      this.cachePolicy = null;
      this.configuration?.reload();
      return this.githubSettings();
    },
  },

  {
    name: "github.repository.detect",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, { input }: OperationCall) {
      const store = this.store;
      return repositoryGitHubRemote(store, input);
    },
  },

  {
    name: "github.repository.connect",
    class: "protect",
    github: "check-in",
    policy: audited,
    async handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      this.configuration?.assertWritable();
      const detected = input.repository
          ? { repositoryId: input.repositoryId, repository: input.repository }
          : await repositoryGitHubRemote(store, input),
        configuration = {
          ...input,
          repository: detected.repository,
          repositoryId: detected.repositoryId,
        },
        execution = await configureGitHubRepository(
          store,
          this.github,
          // The request's fields, which prepareGitHubRepository checks.
          configuration as SetupInput,
        );
      this.configuration?.updateGitHubIssueIntake(execution);
      return { repository: detected.repository, execution };
    },
  },

  {
    name: "github.configure",
    class: "protect",
    github: "check-in",
    policy: audited,
    async handler(this: Operations, { input }: OperationCall) {
      const store = this.store;

      this.configuration?.assertWritable();
      const configured = await configureGitHubRepository(
        store,
        this.github,
        // The request's fields, which prepareGitHubRepository checks.
        input as SetupInput,
      );
      this.configuration?.updateGitHubIssueIntake(configured);
      return configured;
    },
  },

  {
    name: "github.repositories",
    class: "observe",
    github: "check-in",
    policy: routed,
    handler(this: Operations, {}: OperationCall) {
      const store = this.store;
      return {
        available: this.github.available(),
        machine: machineIdentity(store),
        items: store.list("github_repositories"),
      };
    },
  },
];
