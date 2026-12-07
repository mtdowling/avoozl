import {
  type GitHub,
  GitHubHttpError,
  type PullFact,
  type QueueRule,
} from "./github.ts";
import {
  queueMismatch,
  updateCandidate,
  type UpdateCandidate,
} from "./branch-updates.ts";
import { eligible } from "./integration.ts";
import type { Destination } from "./policy.ts";
import type { Journal } from "./state.ts";
import type { Plan } from "./plan.ts";
import { linkedReader } from "./spec/order.ts";
import { parseSpec } from "./spec/parse.ts";
import { placeFor, type SpecFolder } from "./spec/folders.ts";
import { specTasks } from "./spec/spec-tasks.ts";
/** Every progress branch of `epic` starts with this. */
export const progressPrefix = (epic: string) => `avoozl-progress/${epic}/`;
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
  land?: Land,
) {
  let progress = s.progress;
  type Row = {
    number: number;
    head: { ref: string; sha: string; repo: { full_name: string } | null };
    base: { ref: string };
    state: string;
    merged_at: string | null;
    merge_commit_sha: string | null;
    html_url: string;
  };
  const path = `repos/${repo}/pulls`,
    ours = (p: Row) =>
      p.head.repo?.full_name.toLowerCase() === repo.toLowerCase() &&
      p.base.ref === base;
  let pr: Row | undefined;
  if (progress) {
    const rows = h
      .list<Row>(
        `${path}?state=all&head=${encodeURIComponent(repo.split("/")[0] + ":" + progress.branch)}&base=${encodeURIComponent(base)}`,
      )
      .filter((p) => ours(p) && p.head.ref === progress!.branch);
    if (rows.length > 1) throw Error("Multiple PRs claim the progress branch.");
    pr = rows[0];
  }
  // BU8.5: a person may close the progress PR and rebuild it on another
  // progress branch. The open one is the epic's progress PR from then on.
  if (pr ? pr.state !== "open" && !pr.merged_at : !progress && edits.length) {
    const open = h
      .list<Row>(`${path}?state=open&base=${encodeURIComponent(base)}`)
      .filter(
        (p) =>
          ours(p) &&
          p.state === "open" &&
          p.head.ref.startsWith(progressPrefix(s.epic)) &&
          p.head.ref !== progress?.branch,
      );
    if (open.length > 1)
      throw Error(`Multiple open progress PRs for ${s.epic}.`);
    if (open[0]) {
      pr = open[0];
      progress = s.progress = {
        branch: pr.head.ref,
        head: pr.head.sha,
        requested: true,
      };
      if (write) save();
    } else if (pr) {
      // BU8.7: with no open replacement the closed PR is finished. Any tick
      // still missing on the base goes in a new progress PR.
      pr = undefined;
      progress = undefined;
      if (write) {
        delete s.progress;
        save();
      }
    }
  }
  if (progress) {
    if (pr && !pr.merged_at) {
      if (!land) return { state: "review", url: pr.html_url };
      const { conflicted, ...r } = landProgress(
        h,
        repo,
        progress,
        pr.number,
        land,
        write,
        save,
      );
      if (!conflicted || !write) return r;
      // The progress PR is Avoozl's own, built from verified landings, so a
      // conflicting one is closed and rebuilt on the current tip.
      // shortcut: the old progress branch stays; delete it if they pile up.
      h.api(`repos/${repo}/pulls/${pr.number}`, "PATCH", { state: "closed" });
      delete s.progress;
      progress = undefined;
      save();
    } else if (pr?.merged_at) {
      // The PR may have landed after this pass read the tracker's spec files.
      if (pr.merge_commit_sha && !h.compare(repo, pr.merge_commit_sha, tip))
        return { state: "review", url: pr.html_url };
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
      branch: `${progressPrefix(s.epic)}${tree.sha.slice(0, 16)}`,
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
// How the progress PR lands. `ahead` is the PR its line waits for (BU8),
// `cover` says whether the base's rules cover the destination (BU6.2), and
// `queue` reads the base's merge queue rule (MQ1.1).
interface Land {
  dest: Destination;
  auto: boolean;
  ahead?: string;
  cover?: () => boolean;
  queue?: () => QueueRule | undefined;
  workflow?: boolean;
  onUpdateCandidate?: (candidate: UpdateCandidate) => void;
}
// The progress PR lands under the destination that shares the tracker's
// repository and branch: its checks, reviews, landing and method.
function landProgress(
  h: GitHub,
  repo: string,
  progress: NonNullable<Journal["progress"]>,
  number: number,
  land: Land,
  write: boolean,
  save: () => void,
) {
  const start = h.commit(repo, progress.head).parents[0].sha,
    pull = h.observe(
      land.dest,
      progress.branch,
      start,
      { number, repo, branch: progress.branch, head: progress.head },
      repo,
      false,
    )!;
  const out = progressRow(h, repo, progress, number, pull, land, write, save);
  // UL3.3: the candidate carries the row the PR gets. shortcut: a progress
  // PR has no attempt, so its `since` is when it opened; it ranks only
  // against other epics' progress PRs (UL1.2).
  if (land.workflow && land.onUpdateCandidate) {
    const candidate = updateCandidate(land.dest, pull, true, out.wait, () => ({
      red: false,
      ciSpeed: false,
      waiting: 0,
      since: pull.created,
      number: pull.number,
    }));
    if (candidate) land.onUpdateCandidate(candidate);
  }
  return out;
}
function progressRow(
  h: GitHub,
  repo: string,
  progress: NonNullable<Journal["progress"]>,
  number: number,
  pull: PullFact,
  { dest, auto, ahead, cover, queue, workflow }: Land,
  write: boolean,
  save: () => void,
): {
  state: "review";
  url: string;
  wait: string;
  next?: string;
  conflicted?: boolean;
} {
  const at = (wait: string, next?: string) => ({
    state: "review" as const,
    url: pull.url,
    wait,
    ...(next ? { next } : {}),
  });
  const lands = dest.landing !== "human" && auto;
  // BU7: a progress PR Avoozl no longer lands loses auto-merge.
  const disarm = () => {
    if (!progress.armed || !write) return;
    if (pull.autoMerge && pull.id)
      try {
        h.disarmMerge(pull.id);
      } catch (e) {
        if (!(e instanceof GitHubHttpError)) throw e;
        return;
      }
    delete progress.armed;
    save();
  };
  // MQ1.3, BU7: a queue rule Avoozl can't land through holds the PR. It
  // gets no update or merge, and loses auto-merge so GitHub won't queue it.
  // MQ1.1: the rule is read only with the rules read a landing makes, or
  // to decide an update.
  const refused = () => {
    const q = queue?.();
    return q && queueMismatch(q, dest);
  };
  const policy = (why: string) => {
    disarm();
    return at("policy", why);
  };
  // BU6, GP7.2: auto-merge pinned to the head, which stays on through
  // GitHub's update of the branch.
  const arm = (wait: string, on: string) => {
    const why = refused();
    if (why) return policy(why);
    if (progress.armed && (progress.armed === pull.head || pull.autoMerge)) {
      if (write && progress.armed !== pull.head) {
        progress.armed = pull.head;
        save();
      }
      return at(wait, pull.autoMerge ? on : undefined);
    }
    if (!write || !pull.id) return at(wait);
    progress.armed = pull.head;
    save();
    try {
      h.armMerge(dest, pull);
    } catch (e) {
      if (!(e instanceof GitHubHttpError)) throw e;
      delete progress.armed;
      save();
      return at(wait, `GitHub refused auto-merge: ${e.message}`);
    }
    return at(wait, on);
  };
  // Closing a conflicting PR ends its auto-merge.
  if (pull.mergeable === false) return { ...at("conflict"), conflicted: true };
  if (pull.failed.length || pull.changes) {
    disarm();
    return at("conflict");
  }
  // MQ2.1: the queue tests the head on a queue base, so it takes no update.
  const queued = pull.behind && queue?.();
  if (queued) {
    const why = queueMismatch(queued, dest);
    if (why) return policy(why);
  } else if (pull.behind) {
    if (!lands || pull.draft) disarm();
    if (workflow)
      return at(
        "base-update",
        `Waiting for the branch updater on ${pull.url}.`,
      );
    if (pull.pending?.length || !write) return at("base-update");
    if (ahead)
      return at(
        "queued",
        `Waiting for ${ahead} to land or drop out before updating ${pull.url}.`,
      );
    try {
      h.updateBranch(repo, number, pull.head);
    } catch (e) {
      if (!(e instanceof GitHubHttpError)) throw e;
      return at(
        "base-update",
        `GitHub refused to update ${pull.url}: ${e.message}`,
      );
    }
    return at("base-update");
  }
  // MQ2.1: with no update, only GitHub's answer on a clean merge is awaited.
  if (queued && pull.mergeable === null)
    return at(
      "base-update",
      `Waiting for GitHub to say whether ${dest.base} merges cleanly into ${pull.url}.`,
    );
  if (pull.missing.length) {
    // BU6: GitHub merges the up-to-date head once its checks pass.
    if (!lands || pull.draft || !pull.reviewed || !cover?.()) {
      disarm();
      return at("checks");
    }
    return arm("checks", `GitHub merges ${pull.url} once its checks pass.`);
  }
  if (pull.draft || !eligible(pull)) {
    disarm();
    return at("human-review");
  }
  if (!lands) {
    disarm();
    return at("human-merge");
  }
  if (!write) return at("landing");
  if (!h.strictBase(repo, dest.base))
    return at(
      "configuration",
      "Enable strict, enforced checks before automatic merge.",
    );
  const why = refused();
  if (why) return policy(why);
  if (progress.armed === pull.head && pull.autoMerge) return at("landing");
  // GP7.2: where the rules require the gate, GitHub merges the head once it
  // is green. shortcut: GitHub refuses auto-merge on a PR it could merge now,
  // so that head gets the SHA-pinned merge the same rules hold.
  if (cover?.()) {
    const on = arm(
      "landing",
      `GitHub merges ${pull.url} once avoozl/gate is green.`,
    );
    if (!/clean status/i.test(on.next ?? "")) return on;
  }
  h.merge(dest, pull);
  return at("landing");
}
