import fs from "node:fs";
import path from "node:path";
import { SPEC_NAME, specsDirectory } from "./specs-path.ts";
import { SPEC_TEXT } from "./spec-tasks.ts";
export interface SpecFolder {
  name: string;
  exists: boolean;
  flat?: boolean;
  // The folder that holds the spec, relative to the specs path ("" at its top).
  dir?: string;
  // Every place a spec of this name sits, relative to the specs path. The
  // first one supplies `files`; more than one is a duplicate.
  places?: string[];
  files: Record<string, string>;
}
export const STATES = ["todo", "done"];
export function specName(value: string) {
  if (!SPEC_NAME.test(value))
    throw Error(
      "Name a spec with lowercase letters, digits and hyphens, up to 80 characters.",
    );
  return value;
}
// The spec a Markdown file belongs to, from its path relative to the specs
// path. Two folders below a state folder a file or folder is a spec (§D2).
// Elsewhere, a top-level file or folder and a file directly in a state or
// category folder are still specs, in the wrong place.
export function specPlace(relative: string) {
  const parts = relative.split("/"),
    file = parts.at(-1)!,
    state = STATES.includes(parts[0]);
  if (!SPEC_TEXT.test(file) || parts.length > (state ? 4 : 2)) return null;
  const flat = parts.length === 1 || (state && parts.length < 4),
    name = flat ? file.slice(0, -3) : parts.at(-2)!;
  if (!SPEC_NAME.test(name)) return null;
  const dir = parts.slice(0, flat ? -1 : -2).join("/");
  return { name, dir, flat, file };
}
const placeOf = (dir: string, name: string, flat: boolean) =>
  path.posix.join(dir, flat ? `${name}.md` : `${name}/`);
// Group spec files, by their paths relative to the specs path, into specs.
// `only` keeps one spec name. Each returned file still needs its text.
export function placeSpecs(paths: string[], only?: string) {
  const folders = new Map<string, SpecFolder>(),
    files: { folder: SpecFolder; file: string; path: string }[] = [];
  for (const relative of [...paths].sort()) {
    const place = specPlace(relative);
    if (!place || (only && place.name !== only)) continue;
    const { name, dir, flat, file } = place,
      at = placeOf(dir, name, flat);
    let folder = folders.get(name);
    if (!folder) {
      folder = { name, exists: true, flat, dir, places: [at], files: {} };
      folders.set(name, folder);
    } else if (!folder.places!.includes(at)) folder.places!.push(at);
    if (folder.places![0] === at) files.push({ folder, file, path: relative });
  }
  return { folders: [...folders.values()], files };
}
// The expected place of a spec in `category`: a lower-case run of letters
// and digits, with each other run of characters as `-` (§D1).
export const categoryFolder = (category: string) =>
  category
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
export function expectedPlace(
  folder: SpecFolder,
  category: string,
  done: boolean,
) {
  return placeOf(
    `${done ? "done" : "todo"}/${categoryFolder(category)}`,
    folder.name,
    Boolean(folder.flat),
  );
}
// Where a spec belongs once its ticks read `items`: `done` when every box is
// ticked. Nothing without a category.
export function placeFor(
  folder: SpecFolder,
  category: string | undefined,
  items: { mark: string }[],
) {
  if (!category || !categoryFolder(category)) return;
  const done = items.length > 0 && items.every((i) => i.mark === "x");
  return expectedPlace(folder, category, done);
}
// Where an authoring task writes the spec its link names: in `todo/`, in the
// category folder the link names, else in the linking spec's own category
// (SF5.1). Nothing when neither names a category.
export function authoredPlace(
  link: { name: string; dir: string; flat: boolean; file: string },
  category: string | undefined,
) {
  const [state, folder] = link.dir.split("/"),
    named =
      STATES.includes(state) && folder
        ? folder
        : category && categoryFolder(category);
  if (!named) return;
  return path.posix.join(
    "todo",
    named,
    link.flat ? `${link.name}.md` : `${link.name}/${link.file}`,
  );
}
function readFile(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return;
  if (stat.size > 2 * 1024 * 1024)
    throw Error(`Spec file is too large: ${file}`);
  return fs.readFileSync(file, "utf8");
}
// Markdown files up to four folders deep, without following symlinks.
function markdownFiles(dir: string, at = "", depth = 0): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(dir, at), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    const relative = at ? `${at}/${entry.name}` : entry.name;
    if (entry.isDirectory())
      return depth < 3 ? markdownFiles(dir, relative, depth + 1) : [];
    return entry.name.endsWith(".md") ? [relative] : [];
  });
}
export function readFolders(root: string): SpecFolder[] {
  const dir = specsDirectory(root),
    { folders, files } = placeSpecs(markdownFiles(dir));
  for (const { folder, file, path: relative } of files) {
    const text = readFile(path.join(dir, ...relative.split("/")));
    if (text !== undefined) folder.files[file] = text;
  }
  return folders;
}
