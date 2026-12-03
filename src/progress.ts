import type { GitHub } from "./github.ts";
import type { Journal } from "./state.ts";
import type { Plan } from "./plan.ts";
import { linkedReader } from "./spec/order.ts";
import { parseSpec } from "./spec/parse.ts";
import { placeFor, type SpecFolder } from "./spec/folders.ts";
import { specTasks } from "./spec/spec-tasks.ts";
// One tree entry of a progress change: new text, an existing blob kept
// byte for byte, or a deletion (`sha: null`).
export interface Edit {
  path: string;
  mode: string;
  content?: string;
  sha?: string | null;
}
export interface Blob {
  path: string;
  mode: string;
  sha: string;
}
// Tick the boxes of `completed` tasks, and move each spec whose ticks or
// category select another folder (SF4). `tree` lists the blobs at a path or
// under it. Moves ride a change that ticks a box; alone they open nothing.
export function checkboxEdits(
  folders: Map<string, SpecFolder>,
  plan: Plan,
  completed: Set<string>,
  prefix: string,
  tree: (path: string) => Blob[],
): Edit[] {
  const links = linkedReader([...folders.values()]),
    edits: Edit[] = [];
  let ticked = false;
  for (const name of plan.specs) {
    const f = folders.get(name);
    if (!f) continue;
    const taskFile = specTasks(f.files, f.flat);
    if (!taskFile) continue;
    const items = parseSpec({ ...f, linked: links }).items,
      rows = f.files[taskFile.file].split("\n"),
      checked = new Set<number>();
    let changed = false;
    for (const item of [...items].reverse()) {
      const kids = items.filter((i) => i.parent?.line === item.line),
        members = item.spec
          ? plan.tasks.filter(
              (t) =>
                t.spec === item.spec ||
                plan.parents[t.spec]?.includes(item.spec!),
            )
          : [];
      const complete = kids.length
        ? kids.every((i) => checked.has(i.line))
        : item.spec
          ? members.length > 0 && members.every((t) => completed.has(t.id))
          : !!item.id && completed.has(item.id);
      if (!complete) continue;
      checked.add(item.line);
      if (
        item.mark === "x" ||
        plan.tasks.some((t) => t.id === item.id && t.manual)
      )
        continue;
      const old = rows[item.line - 1];
      rows[item.line - 1] = old.replace(/^(\s*[-*+] \[)[ ~-]\]/, "$1x]");
      changed ||= old !== rows[item.line - 1];
    }
    ticked ||= changed;
    const files = { ...f.files, [taskFile.file]: rows.join("\n") },
      { items: after, category } = parseSpec({ ...f, files, linked: links }),
      from = f.places?.[0],
      to = placeFor(f, category, after),
      at = (place: string) => `${prefix}/${place.replace(/\/$/, "")}`,
      path = [
        prefix,
        ...(f.dir ? [f.dir] : []),
        ...(f.flat ? [] : [name]),
        taskFile.file,
      ].join("/");
    if (from && to && from !== to)
      for (const blob of tree(at(from))) {
        const moved = at(to) + blob.path.slice(at(from).length);
        edits.push(
          { path: blob.path, mode: blob.mode, sha: null },
          changed && blob.path === path
            ? { path: moved, mode: blob.mode, content: files[taskFile.file] }
            : { path: moved, mode: blob.mode, sha: blob.sha },
        );
      }
    else if (changed)
      edits.push({
        path,
        content: files[taskFile.file],
        mode: tree(path)[0].mode,
      });
  }
  return ticked ? edits : [];
}
export function progressPR(
  h: GitHub,
  repo: string,
  base: string,
  tip: string,
  s: Journal,
  edits: Edit[],
  write: boolean,
  save: () => void,
) {
  let progress = s.progress;
  if (progress) {
    const path = `repos/${repo}/pulls`,
      rows = h
        .list<{
          number: number;
          head: { ref: string; repo: { full_name: string } | null };
          base: { ref: string };
          state: string;
          merged_at: string | null;
          html_url: string;
        }>(
          `${path}?state=all&head=${encodeURIComponent(repo.split("/")[0] + ":" + progress.branch)}&base=${encodeURIComponent(base)}`,
        )
        .filter(
          (p) =>
            p.head.ref === progress!.branch &&
            p.head.repo?.full_name.toLowerCase() === repo.toLowerCase() &&
            p.base.ref === base,
        );
    if (rows.length > 1) throw Error("Multiple PRs claim the progress branch.");
    const pr = rows[0];
    if (pr && !pr.merged_at)
      return {
        state: pr.state === "open" ? "review" : "closed",
        url: pr.html_url,
      };
    if (pr?.merged_at) {
      delete s.progress;
      progress = undefined;
    } else if (progress.requested)
      return { state: "unknown", branch: progress.branch };
  }
  if (!edits.length) return { state: "recorded" };
  if (!write) return { state: "pending", files: edits.map((e) => e.path) };
  if (!progress) {
    const tree = h.api<{ sha: string }>(`repos/${repo}/git/trees`, "POST", {
      base_tree: h.commit(repo, tip).tree.sha,
      tree: edits.map((e) => ({ ...e, type: "blob" })),
    });
    const commit = h.newCommit(
      repo,
      tree.sha,
      [tip],
      `Record task progress for ${s.epic}`,
    );
    progress = s.progress = {
      branch: `avoozl-progress/${s.epic}/${tree.sha.slice(0, 16)}`,
      head: commit,
    };
    save();
  }
  const head = h.ref(repo, progress.branch);
  if (head && head !== progress.head)
    throw Error("The progress branch belongs to a different commit.");
  if (!head) h.createRef(repo, progress.branch, progress.head);
  progress.requested = true;
  save();
  const p = h.api<{ html_url: string }>(`repos/${repo}/pulls`, "POST", {
    head: progress.branch,
    base,
    title: `Record progress for ${s.epic}`,
    body: "Verified task and group checkbox updates.",
  });
  return { state: "review", url: p.html_url };
}
