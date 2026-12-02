// Preserve original line numbers when reading a single file's Tasks section.
export const TASKS_FILE = "tasks.md";
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^(#{1,6})\s/;
const TASKS_HEADING = /^##[ \t]+Tasks[ \t]*#*[ \t]*$/;
// A reference-style link definition, `[label]: target`. A single file's task
// text keeps these lines, so a task title's link reads its target.
export const LINK_DEFINITION = /^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?/;
// A Markdown file directly in a spec folder is part of the spec.
export const SPEC_TEXT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.md$/;

// The 1-based line of each `## Tasks` heading outside fences, and the line
// after the section ends: {start, end}, or null when there is none.
export function tasksSection(text: unknown) {
  if (typeof text !== "string") return null;
  const lines = text.split("\n");
  let fenced = false,
    start = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].replace(/\r$/, "");
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced) continue;
    const heading = HEADING.exec(line);
    if (start && heading && heading[1].length <= 2)
      return { start, end: index + 1 };
    if (!start && TASKS_HEADING.test(line)) start = index + 1;
  }
  return start ? { start, end: lines.length + 1 } : null;
}

// Every file of `files` that holds a task list: tasks.md, then each other
// spec file with a `## Tasks` section, by name. parseSpec diagnoses duplicates.
export function taskFiles(
  files: Record<string, string | undefined> = {},
  flat = false,
) {
  if (flat)
    return Object.keys(files).filter((file) => tasksSection(files[file]));
  return [
    ...(files[TASKS_FILE] === undefined ? [] : [TASKS_FILE]),
    ...Object.keys(files)
      .filter(
        (file) =>
          file !== TASKS_FILE &&
          SPEC_TEXT.test(file) &&
          tasksSection(files[file]),
      )
      .sort(),
  ];
}

// The task text of `file` (see the top of this file).
export function taskText(file: string, text: string, flat = false) {
  if ((!flat && file === TASKS_FILE) || typeof text !== "string") return text;
  const section = tasksSection(text);
  if (!section) return "";
  const lines = text.split("\n");
  let front = 0;
  if (/^\uFEFF?---[ \t]*\r?$/.test(lines[0]))
    front =
      lines.findIndex(
        (row, index) => index > 0 && /^(?:---|\.\.\.)[ \t]*\r?$/.test(row),
      ) + 1;
  let fenced = false;
  return lines
    .map((line, index) => {
      const at = index + 1;
      if (at <= front) return line;
      if (FENCE.test(line)) fenced = !fenced;
      if (at <= section.start || at >= section.end)
        return !fenced && LINK_DEFINITION.test(line) ? line : "";
      return !fenced && /^#{3,6}\s/.test(line) ? line.slice(1) : line;
    })
    .join("\n");
}

// {file, text} for the spec's task list, or null when it has none.
export function specTasks(files: Record<string, string> = {}, flat = false) {
  const file = taskFiles(files, flat)[0];
  return file === undefined
    ? null
    : { file, text: taskText(file, files[file], flat) };
}
