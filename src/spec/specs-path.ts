import fs from "node:fs";
import path from "node:path";

export const DEFAULT_SPECS_PATH = ".kiro/specs";
export const SPEC_NAME = /^[a-z0-9][a-z0-9-]{0,79}$/;
const SEGMENT = /^[A-Za-z0-9._-]+$/;

// Why `value` is not a specs path, or null. Checks the text only.
export function specsPathProblem(value: unknown) {
  if (typeof value !== "string" || !value.length || value.length > 200)
    return "specs.path is a relative folder of 1 to 200 characters, such as .kiro/specs.";
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value))
    return "specs.path must be relative to the repository root.";
  const parts = value.replace(/\/+$/, "").split("/");
  if (parts.some((part) => part === ".." || part === "."))
    return "specs.path may not name . or .. folders.";
  if (parts.some((part) => !SEGMENT.test(part)))
    return "specs.path folders use letters, digits, '.', '_' and '-', separated by '/'.";
  return null;
}

// Prefer the committed runner policy for a connected checkout. A draft-only
// checkout can select its folder without configuring a GitHub runner.
function setting(root: string): unknown {
  for (const file of [".github/avoozl-toolkit.json", ".avoozl.json"]) {
    const name = path.join(root, file);
    try {
      const config = JSON.parse(fs.readFileSync(name, "utf8"));
      return file === ".avoozl.json" ? config.specs?.path : config.specsPath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw Error(`Cannot read ${name}: ${(error as Error).message}`);
    }
  }
}

function inside(root: string, target: string) {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

// The checked specs path of the checkout at `root`, with `/` separators and
// no trailing slash. With no root it is the default.
export function specsPath(root: string | null | undefined): string {
  const value = root ? setting(root) : undefined;
  if (!root) return DEFAULT_SPECS_PATH;
  const problem = specsPathProblem(value ?? DEFAULT_SPECS_PATH);
  if (problem) throw Error(`${root}: ${problem}`);
  const clean = String(value ?? DEFAULT_SPECS_PATH).replace(/\/+$/, "");
  // A symlink anywhere on the path may not lead out of the checkout: the
  // deepest folder of it that exists must resolve inside the root.
  let real: string | null = null;
  for (
    let at = clean.split("/");
    at.length && real === null;
    at = at.slice(0, -1)
  )
    try {
      real = fs.realpathSync.native(path.join(root, ...at));
    } catch {
      // Not there yet; try its parent.
    }
  if (real !== null && !inside(fs.realpathSync.native(root), real))
    throw Error(`Spec path ${clean} leads outside the repository.`);
  return clean;
}

// The specs folder on disk.
export const specsDirectory = (root: string) =>
  path.join(root, specsPath(root));
