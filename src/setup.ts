import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GitHub, SetupNeeded } from "./github.ts";
import { repository } from "./policy.ts";
import { checkPolicy } from "./policy-check.ts";
import { RateLimited } from "./poll-cache.ts";
import { setupLabels } from "./spec-issues.ts";
import { checkoutRepo, trackerPolicy } from "./tracker.ts";

const harnessDirs = { codex: ".agents", claude: ".claude" } as const;
type Harness = keyof typeof harnessDirs;
export const introduction =
  "Merge a spec PR to approve an epic. Your coding chat can then work through its tasks and bring you the PRs that need review.";

function installDriver(home: string) {
  const source = resolve(fileURLToPath(new URL("../", import.meta.url)));
  const prefix = join(home, ".local", "share", "avoozl-epic");
  const pkg = join(prefix, "node_modules", "avoozl");
  if (!existsSync(pkg) || realpathSync(pkg) !== source) {
    if (!existsSync(join(source, "dist", "cli.js")))
      throw Error(
        "Build the toolkit with npm run build before running setup from source.",
      );
    // npm exec may discard its cached package. Install the files it supplied
    // into the same private prefix the skill uses on later wakes.
    execFileSync(
      "npm",
      [
        "install",
        "--prefix",
        prefix,
        "--install-links",
        "--ignore-scripts",
        "--offline",
        "--no-save",
        "--package-lock=false",
        "--no-audit",
        "--no-fund",
        source,
      ],
      { cwd: tmpdir(), stdio: ["ignore", "pipe", "pipe"] },
    );
  }
  return join(pkg, "skill", "avoozl-epic");
}

function register(home: string, harness: Harness, directory: string) {
  const path = join(home, harnessDirs[harness], "skills", "avoozl-epic");
  mkdirSync(dirname(path), { recursive: true });
  try {
    symlinkSync(directory, path, "dir");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!existsSync(path) || realpathSync(path) !== realpathSync(directory))
      return { harness, path, registered: false };
  }
  return { harness, path, registered: true };
}

interface TrackerSetup {
  state:
    | "git"
    | "checkout"
    | "access"
    | "ready"
    | "policy"
    | SetupNeeded["kind"]
    | "error";
  repo?: string;
  login?: string;
  retryAt?: string;
  detail: string;
  /** Gaps that leave landings unverified until someone acts. */
  warnings?: string[];
  /** Defaults that don't apply, such as early start off without squash. */
  notes?: string[];
  next: string;
}

function inspectTracker(
  root: string,
  requested: string | undefined,
): TrackerSetup {
  let checkout: string | undefined;
  let login: string | undefined;
  try {
    checkout = checkoutRepo(root, true);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return {
        state: "git",
        detail: "Install Git to drive an epic from this checkout.",
        next: "Help me install Git and finish setup.",
      };
  }
  const repo = requested ?? checkout;
  if (!repo) {
    return {
      state: "checkout",
      detail: "Open your GitHub checkout or supply --repo OWNER/TRACKER.",
      next: "Help me select the GitHub repository for this epic and finish setup.",
    };
  }
  try {
    const hub = new GitHub();
    login = hub.login();
    const access = (target: string): TrackerSetup => ({
      state: "access",
      repo,
      login,
      detail: `GitHub did not confirm write access to ${target} for ${login}.`,
      next: `Help me check my GitHub access to ${target} and finish setup for ${repo}.`,
    });
    if (!hub.writer(repo, login)) return access(repo);
    const policy = trackerPolicy(hub, repo);
    if (
      checkout &&
      checkout.toLowerCase() !== repo.toLowerCase() &&
      Object.values(policy.repositories).some(
        (d) => d.repository.toLowerCase() === checkout.toLowerCase(),
      ) &&
      !hub.writer(checkout, login)
    )
      return access(checkout);
    const { problems, warnings, notes } = checkPolicy(hub, policy, login);
    if (problems.length)
      return {
        state: "policy",
        repo,
        login,
        detail: problems.join(" "),
        warnings,
        next: `Help me fix the task landing rules in ${repo}'s .github/avoozl-toolkit.json so its task PRs can land and verify, then run setup again.`,
      };
    // GP9.2: a ready tracker finds its spec issues by label.
    hub.labels = policy.labels;
    const labels = setupLabels(hub, repo);
    return {
      state: "ready",
      repo,
      login,
      warnings: [...warnings, ...labels.warnings],
      notes,
      detail: `${repo} already has rules for checking and merging task PRs.${labels.labeled ? ` Added the ${policy.labels.spec} label to its spec issues.` : ""}`,
      next: `Show me the approved epics I can drive in ${repo}. If the list is empty, ask what I want to ship and help me draft a spec PR.`,
    };
  } catch (error) {
    if (error instanceof RateLimited)
      return {
        state: "error",
        repo,
        login,
        retryAt: error.retryAt,
        detail: error.message,
        next: `Resume setup at ${error.retryAt}.`,
      };
    const state = error instanceof SetupNeeded ? error.kind : "error";
    return {
      state,
      repo,
      login,
      detail: error instanceof Error ? error.message : String(error),
      next:
        state === "tracker-policy"
          ? `Help me plan my first epic in ${repo}. Find or open the one-time setup PR using our existing CI checks, give me the link, and ask what I want to ship.`
          : `Help me resolve the setup check for ${repo} and run setup again.`,
    };
  }
}

export function setup(root: string, requested?: string, harness?: string) {
  const repo = requested === undefined ? undefined : repository(requested);
  if (harness !== undefined && harness !== "codex" && harness !== "claude")
    throw Error("Choose --harness codex or --harness claude.");
  const harnesses: Harness[] = harness ? [harness] : ["codex", "claude"];
  const home = homedir(),
    directory = installDriver(home);
  const registrations = harnesses.map((name) =>
    register(home, name, directory),
  );
  const skill = join(directory, "SKILL.md");
  const { next, ...tracker } = inspectTracker(root, repo);
  const instruction = registrations.every((r) => r.registered)
    ? "Use the avoozl-epic skill."
    : `Read the driver skill at ${skill}.`;
  return { ...tracker, registrations, skill, prompt: `${instruction} ${next}` };
}

export type SetupReport = ReturnType<typeof setup>;
export function setupText(report: SetupReport) {
  const registered = report.registrations
    .filter((r) => r.registered)
    .map((r) => (r.harness === "codex" ? "Codex" : "Claude Code"));
  return [
    introduction,
    "",
    report.detail,
    ...(report.warnings ?? []).map((w) => `Warning: ${w}`),
    ...(report.notes ?? []).map((n) => `Note: ${n}`),
    ...(report.login ? [`Signed in to GitHub as ${report.login}.`] : []),
    ...(registered.length
      ? [`Driver available in ${registered.join(" and ")}.`]
      : []),
    ...report.registrations
      .filter((r) => !r.registered)
      .map((r) => `Kept the existing ${r.harness} skill at ${r.path}.`),
    "",
    "Open a coding chat in your SDK checkout and paste this request.",
    report.prompt,
  ].join("\n");
}
