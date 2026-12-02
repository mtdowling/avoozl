import fs from "node:fs";
import path from "node:path";
import { SPEC_NAME, specsDirectory } from "./specs-path.ts";
import { SPEC_TEXT } from "./spec-tasks.ts";
export interface SpecFolder {
  name: string;
  exists: boolean;
  flat?: boolean;
  files: Record<string, string>;
}
export function specName(value: string) {
  if (!SPEC_NAME.test(value))
    throw Error(
      "Name a spec with lowercase letters, digits and hyphens, up to 80 characters.",
    );
  return value;
}
function readFile(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return;
  if (stat.size > 2 * 1024 * 1024)
    throw Error(`Spec file is too large: ${file}`);
  return fs.readFileSync(file, "utf8");
}
export function readFolders(root: string): SpecFolder[] {
  const dir = specsDirectory(root);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const folders = new Map<string, SpecFolder>();
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const flat = entry.isFile() && entry.name.endsWith(".md");
    const name = flat ? entry.name.slice(0, -3) : entry.name;
    if ((!flat && !entry.isDirectory()) || !SPEC_NAME.test(name)) continue;
    if (folders.has(name)) throw Error(`Spec ${name} exists in both layouts.`);
    const folder = flat ? dir : path.join(dir, name);
    const names = flat
      ? [entry.name]
      : fs
          .readdirSync(folder)
          .filter((f) => SPEC_TEXT.test(f))
          .sort();
    const files: Record<string, string> = {};
    for (const file of names) {
      const text = readFile(path.join(folder, file));
      if (text !== undefined) files[file] = text;
    }
    folders.set(name, { name, files, exists: true, flat });
  }
  return [...folders.values()];
}
