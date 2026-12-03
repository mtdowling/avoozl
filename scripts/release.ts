// Publishes release vMAJOR.MINOR.PATCH from package.json's version with the
// packed tarball, then, from v1.0.0 on, moves the vMAJOR tag that callers
// of the gate workflow pin to the release commit (GP11.1, GP11.2). Run it
// yourself from a clean checkout of main: it uses your git and gh sign-in,
// which the tag ruleset lets move the tag. No workflow moves it.
//
//   node scripts/release.ts
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Runs git, gh or npm in the checkout and returns stdout; tests pass a fake. */
export type Run = (command: "git" | "gh" | "npm", args: string[]) => string;

/** Releases the checkout at `root` and returns the release tag. */
export function release(run: Run, root: string, log = console.log) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const version: string = pkg.version;
  const tag = `v${version}`;
  const major = Number(version.split(".")[0]);
  const repo = /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/.exec(
    pkg.repository.url,
  )?.[1];
  if (!repo) throw Error(`No GitHub repository in ${pkg.repository.url}.`);
  const remote = (ref: string) =>
    run("git", ["ls-remote", "--tags", "origin", `refs/tags/${ref}`]).trim();

  if (run("git", ["status", "--porcelain"]).trim())
    throw Error("The checkout has uncommitted changes. Commit or stash them.");
  run("git", ["fetch", "origin", "main"]);
  const head = run("git", ["rev-parse", "HEAD"]).trim();
  const main = run("git", ["rev-parse", "origin/main"]).trim();
  if (head !== main)
    throw Error(`HEAD ${head} is not origin/main ${main}. Check out main.`);
  if (remote(tag)) throw Error(`Tag ${tag} already exists on origin.`);

  const temp = mkdtempSync(join(tmpdir(), "avoozl-release-"));
  try {
    run("npm", ["pack", "--pack-destination", temp]);
    const tarball = join(temp, `${pkg.name}-${version}.tgz`);
    run("gh", [
      "release",
      "create",
      tag,
      tarball,
      "--repo",
      repo,
      "--target",
      head,
      "--title",
      tag,
      "--generate-notes",
    ]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  log(`Released ${tag} at ${head}.`);
  if (major < 1) return tag;

  // §D9: moving vMAJOR is the only forced ref update. A new major creates
  // its tag and leaves the old one where it is.
  const moving = `v${major}`;
  if (remote(moving))
    run("gh", [
      "api",
      "-X",
      "PATCH",
      `repos/${repo}/git/refs/tags/${moving}`,
      "-f",
      `sha=${head}`,
      "-F",
      "force=true",
    ]);
  else
    run("gh", [
      "api",
      "-X",
      "POST",
      `repos/${repo}/git/refs`,
      "-f",
      `ref=refs/tags/${moving}`,
      "-f",
      `sha=${head}`,
    ]);
  log(`Moved ${moving} to ${head}.`);
  return tag;
}

const root = fileURLToPath(new URL("..", import.meta.url));
const argv1 = process.argv[1];
if (
  argv1 &&
  realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
)
  try {
    release(
      (command, args) =>
        execFileSync(command, args, {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "inherit"],
        }),
      root,
    );
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
