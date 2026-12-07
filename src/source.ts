import { checkboxEdits, type Blob } from "./progress.ts";
import { execFileSync } from "node:child_process";
import { fetched, git } from "./github-api.ts";
import { specTasks } from "./spec/spec-tasks.ts";
import { specItems } from "./spec/items.ts";
import { SPEC_NAME } from "./spec/specs-path.ts";
import { Ledger, type Evidence, type Journal } from "./state.ts";
import type { Samples } from "./queue-cap.ts";
import { placeSpecs, specPlace, type SpecFolder } from "./spec/folders.ts";
import { linkedReader } from "./spec/order.ts";
import { compile, epicRoots, revision } from "./plan.ts";
import { GitHub, type Issue } from "./github.ts";
import { checkProjectEpics, target, type Policy } from "./policy.ts";
export interface Approval {
  sha: string;
  revision: string;
  actor: string;
  via: string;
  pull: number;
  at: string;
  /** IS10.1: the spec's path at `sha`, a folder ending in `/`. Not stored. */
  path?: string;
}
// Read an existing complete checkout when it contains the observed tip. A shallow CI
// checkout needs full first-parent history. Keep the temporary object store private.
function withHistory<T>(
  root: string,
  repo: string,
  branch: string,
  tip: string,
  body: (root: string) => T,
): T {
  let usable = false;
  try {
    usable =
      git(root, ["rev-parse", "--is-shallow-repository"]).trim() === "false" &&
      git(root, ["cat-file", "-t", tip]).trim() === "commit";
  } catch {}
  if (usable) return body(root);
  return fetched(repo, branch, (dir) => {
    git(dir, ["cat-file", "-e", `${tip}^{commit}`]);
    return body(dir);
  });
}
export { git };
export class Source {
  constructor(readonlyRoot: string, readonlyPath: string) {
    this.root = readonlyRoot;
    this.path = readonlyPath;
  }
  root: string;
  path: string;
  // Each file blob at `sha`, by its path relative to the specs path.
  private blobs(sha: string) {
    const prefix = this.path + "/";
    const oids = new Map<string, string>();
    for (const entry of git(this.root, ["ls-tree", "-rz", sha, "--", prefix])
      .split("\0")
      .filter(Boolean)) {
      const [meta, filePath] = entry.split("\t"),
        [mode, type, oid] = meta.split(" ");
      if (type === "blob" && ["100644", "100755"].includes(mode))
        oids.set(filePath.slice(prefix.length), oid);
    }
    return oids;
  }
  folders(sha: string, only?: string) {
    return this.read(this.blobs(sha), only);
  }
  // The specs at `sha` outside done/, plus each done spec an open spec
  // links, so listing epics reads no other finished spec (SF2.4).
  open(sha: string) {
    const done = new Map<string, string>(),
      rest = new Map<string, string>();
    for (const [file, oid] of this.blobs(sha))
      (file.startsWith("done/") ? done : rest).set(file, oid);
    const result = this.read(rest),
      names = placeSpecs([...done.keys()]).folders.map((f) => f.name);
    for (;;) {
      const links = linkedReader([...result.values()]),
        wanted = names.filter((n) => !result.has(n) && links.linkers(n).length);
      if (!wanted.length) return result;
      const linked = [...done].filter(([file]) =>
        wanted.includes(specPlace(file)?.name ?? ""),
      );
      for (const [name, f] of this.read(new Map(linked))) result.set(name, f);
    }
  }
  private read(oids: Map<string, string>, only?: string) {
    const placed = placeSpecs([...oids.keys()], only),
      result = new Map(placed.folders.map((f) => [f.name, f]));
    const blobs = placed.files.map((f) => ({ ...f, oid: oids.get(f.path)! }));
    if (blobs.length) {
      const output = execFileSync(
        "git",
        ["-C", this.root, "cat-file", "--batch"],
        {
          input: blobs.map((b) => b.oid).join("\n") + "\n",
          maxBuffer: 64 * 1024 * 1024,
        },
      );
      let offset = 0;
      for (const b of blobs) {
        const end = output.indexOf(10, offset),
          header = output.toString("utf8", offset, end).split(" "),
          size = Number(header[2]);
        if (
          header[0] !== b.oid ||
          !Number.isSafeInteger(size) ||
          size < 0 ||
          size > 2 * 1024 * 1024
        )
          throw Error(`Cannot read spec blob ${b.file}.`);
        b.folder.files[b.file] = output.toString(
          "utf8",
          end + 1,
          end + 1 + size,
        );
        offset = end + size + 2;
      }
    }
    return result;
  }
  merged(hub: GitHub, repo: string, base: string, tip: string, sha: string) {
    const [parents, subject] = git(this.root, [
      "show",
      "-s",
      "--format=%P%n%s",
      sha,
    ])
      .trimEnd()
      .split("\n");
    const number = /^Merge pull request #(\d+)\b|\(#(\d+)\)$/.exec(
      subject ?? "",
    );
    const pull = hub.mergedPull(
      repo,
      sha,
      base,
      Number(number?.[1] ?? number?.[2]) || undefined,
      parents.split(" ").length > 1,
    );
    if (!pull || pull.sha === sha) return pull;
    // A rebase PR can change the spec before its final commit. Bind the
    // associated commit to the landed first-parent range on this branch.
    if (
      !Number.isSafeInteger(pull.commits) ||
      pull.commits < 2 ||
      !hub.compare(repo, pull.sha, tip)
    )
      return null;
    const landed = git(this.root, [
      "rev-list",
      "--parents",
      "--first-parent",
      `--max-count=${pull.commits}`,
      pull.sha,
    ])
      .trim()
      .split("\n");
    for (const line of landed) {
      const [commit, , secondParent] = line.split(" ");
      if (secondParent) break;
      if (commit === sha) return pull;
    }
    return null;
  }
  history(tip: string, name: string) {
    const prefix = `${this.path}/${name}`,
      placed = `${this.path}/*/${name}`;
    return git(this.root, [
      "rev-list",
      "--first-parent",
      tip,
      "--",
      prefix + "/",
      prefix + ".md",
      placed + "/",
      placed + ".md",
    ])
      .trim()
      .split("\n")
      .filter(Boolean);
  }
  manual(
    hub: GitHub,
    repo: string,
    p: Policy,
    tip: string,
    spec: SpecFolder,
    id: string,
  ): Evidence | null {
    const tick = (sha: string) => {
      const f = this.folders(sha, spec.name).get(spec.name);
      return (
        f &&
        revision(f) === revision(spec) &&
        specItems(f.name, specTasks(f.files, f.flat)?.text ?? "").some(
          (i) => i.id === id && i.mark === "x",
        )
      );
    };
    for (const sha of this.history(tip, spec.name)) {
      const parent = git(this.root, ["show", "-s", "--format=%P", sha])
        .trim()
        .split(" ")[0];
      if (!tick(sha)) return null;
      if (parent && tick(parent)) continue;
      const pull = this.merged(hub, repo, p.specsBranch, tip, sha);
      if (
        !pull ||
        !tick(pull.sha) ||
        !hub.manualSigner(repo, pull, p.approvers, p.runner)
      )
        return null;
      return {
        task: id,
        repository: repo,
        head: pull.sha,
        commit: pull.sha,
        at: pull.at,
        url: `https://github.com/${repo}/pull/${pull.number}`,
      };
    }
    return null;
  }

  // The newest first-parent commit that unticked each of `ids`, open at `tip`.
  // shortcut: walks the spec's whole history while an id was never ticked;
  // bound it by the landing time if long-lived specs make passes slow.
  unticks(tip: string, name: string, ids: Set<string>) {
    const found: Record<string, { commit: string; at: string }> = {},
      pending = new Set(ids);
    let later: string | undefined;
    for (const sha of this.history(tip, name)) {
      if (!pending.size) break;
      const f = this.folders(sha, name).get(name),
        items = f
          ? specItems(f.name, specTasks(f.files, f.flat)?.text ?? "")
          : [];
      for (const i of items)
        if (i.id && i.mark === "x" && pending.delete(i.id) && later)
          found[i.id] = {
            commit: later,
            at: git(this.root, ["show", "-s", "--format=%cI", later]).trim(),
          };
      later = sha;
    }
    return found;
  }

  approval(
    hub: GitHub,
    repo: string,
    p: Policy,
    tip: string,
    spec: SpecFolder,
    unmerged?: (sha: string) => void,
  ): Approval | null {
    const expected = revision(spec);
    // The newest commit that changed the revision without a merged PR.
    let newest: string | undefined;
    for (const sha of this.history(tip, spec.name)) {
      const f = this.folders(sha, spec.name).get(spec.name);
      const parent = git(this.root, ["show", "-s", "--format=%P", sha])
          .trim()
          .split(" ")[0],
        before = parent
          ? this.folders(parent, spec.name).get(spec.name)
          : undefined;
      if (!f || (before && revision(before) === revision(f))) continue;
      const pull = this.merged(hub, repo, p.specsBranch, tip, sha);
      if (pull) {
        const landed =
          pull.sha === sha
            ? f
            : this.folders(pull.sha, spec.name).get(spec.name);
        if (landed && revision(landed) === expected)
          return {
            sha: pull.sha,
            revision: expected,
            actor: pull.merger?.login ?? "GitHub",
            via: "merged PR",
            pull: pull.number,
            at: pull.at,
            path: landed.places?.[0] && `${this.path}/${landed.places[0]}`,
          };
        if (newest) unmerged?.(newest);
        return null;
      }
      newest ??= sha;
    }
    return null;
  }
}
export function withSpecs<T>(
  root: string,
  repo: string,
  p: Policy,
  hub: GitHub,
  read: (source: Source, tip: string, folders: Map<string, SpecFolder>) => T,
  open = false,
) {
  const tip = hub.ref(repo, p.specsBranch);
  if (!tip) throw Error("Specs branch is missing.");
  return withHistory(root, repo, p.specsBranch, tip, (dir) => {
    const source = new Source(dir, p.specsPath);
    return read(source, tip, open ? source.open(tip) : source.folders(tip));
  });
}
/**
 * MQ19.4, MQ19.5: the merged epics and, by epic, the build samples of each
 * state the search read, so the measured cap costs no further read.
 */
export function epicsAndSamples(
  root: string,
  repo: string,
  p: Policy,
  hub: GitHub,
) {
  const samples = new Map<string, Samples | undefined>();
  const names = mergedEpics(root, repo, p, hub, undefined, (name, state) =>
    samples.set(name, state.capSamples),
  );
  return { names, samples };
}
export function mergedEpics(
  root: string,
  repo: string,
  p: Policy,
  hub: GitHub,
  /** Keeps only the epics this takes, given the root and its specs, unread. */
  wanted?: (name: string, specs: string[]) => boolean,
  /** MQ19.4, MQ19.5: each state this read, with no read of its own. */
  onState?: (name: string, state: Journal) => void,
) {
  return withSpecs(
    root,
    repo,
    p,
    hub,
    (source, tip, folders) => {
      const all = [...folders.values()];
      const roots = epicRoots(all).filter((name) => {
        if (wanted && !wanted(name, compile(name, all).specs)) return false;
        const { sha, state } = new Ledger(hub, repo, name).read();
        onState?.(name, state);
        if (
          state.completed &&
          state.completedTip &&
          hub.compare(repo, state.completedTip, tip)
        ) {
          if (state.completedTip === tip) return false;
          // A pure move between folders keeps a completed epic closed (SF3.2).
          const changed = git(source.root, [
            "diff",
            "--name-only",
            "-M100%",
            "--diff-filter=r",
            state.completedTip,
            tip,
            "--",
            p.specsPath + "/",
          ]);
          if (!changed) return false;
        }
        return (
          !!sha || !!source.approval(hub, repo, p, tip, folders.get(name)!)
        );
      });
      // A final progress PR can move the root to done/ before the next
      // driver pass closes its tracking issue. Pick up that last pass.
      if (!wanted && p.progress === "pull")
        for (const issue of hub.list<Issue>(
          `repos/${repo}/issues?state=open`,
        )) {
          const name = /^<!-- avoozl-spec:([^\s]+) -->\r?$/m.exec(
            issue.body ?? "",
          )?.[1];
          if (
            issue.pull_request ||
            !name ||
            !SPEC_NAME.test(name) ||
            folders.has(name)
          )
            continue;
          const { state } = new Ledger(hub, repo, name).read();
          if (
            !state.completed &&
            state.specIssues[name]?.number === issue.number &&
            source.folders(tip, name).has(name)
          )
            roots.push(name);
        }
      return roots;
    },
    true,
  );
}
export function loadApproved(
  root: string,
  repo: string,
  p: Policy,
  name: string,
  hub: GitHub,
) {
  return withSpecs(root, repo, p, hub, (source, tip, folders) => {
    checkProjectEpics(p, epicRoots([...folders.values()]));
    const dir = source.root,
      plan = compile(name, [...folders.values()]),
      approvals: Record<string, Approval | null> = {},
      unmerged: Record<string, string> = {};
    for (const n of plan.specs) {
      const f = folders.get(n);
      approvals[n] = f
        ? source.approval(hub, repo, p, tip, f, (sha) => (unmerged[n] = sha))
        : null;
    }
    const manual: Record<string, Evidence> = Object.create(null),
      unticked: Record<string, { commit: string; at: string }> =
        Object.create(null);
    const bySpec = Map.groupBy(
      plan.tasks.filter((t) => !t.linked),
      (t) => t.spec,
    );
    for (const [name, tasks] of bySpec) {
      const approved = approvals[name];
      if (!approved) continue;
      const destination = target(p, tasks[0].id, tasks[0].repo);
      const branch =
        p.progress === "worker" &&
        destination.repository.toLowerCase() === repo.toLowerCase()
          ? destination.base
          : p.specsBranch;
      const doneTip = branch === p.specsBranch ? tip : hub.ref(repo, branch);
      if (!doneTip) throw Error(`Missing task destination ${repo}:${branch}.`);
      withHistory(dir, repo, branch, doneTip, (checkout) => {
        let doneSource = new Source(checkout, p.specsPath),
          doneBranch = branch,
          checkedTip = doneTip;
        let f =
          doneTip === tip
            ? folders.get(name)
            : doneSource.folders(doneTip, name).get(name);
        if (!f || revision(f) !== approved.revision) {
          // Only read checkboxes that correspond to the merged task definitions.
          doneSource = source;
          doneBranch = p.specsBranch;
          checkedTip = tip;
          f = folders.get(name);
        }
        if (!f || revision(f) !== approved.revision) {
          approvals[name] = null;
          return;
        }
        const checked = new Set(
          specItems(name, specTasks(f.files, f.flat)?.text ?? "")
            .filter((i) => i.mark === "x")
            .map((i) => i.id),
        );
        for (const t of tasks) {
          t.checked = checked.has(t.id);
          if (t.manual) {
            if (t.checked) {
              const proof = doneSource.manual(
                hub,
                repo,
                { ...p, specsBranch: doneBranch },
                checkedTip,
                f,
                t.id,
              );
              if (proof) manual[t.id] = proof;
            }
          }
        }
        const open = new Set(
          tasks.filter((t) => !t.manual && !t.checked).map((t) => t.id),
        );
        if (open.size)
          Object.assign(unticked, doneSource.unticks(checkedTip, name, open));
      });
    }
    const blobs: Blob[] = [];
    if (p.progress === "pull")
      for (const entry of git(dir, [
        "ls-tree",
        "-rz",
        tip,
        "--",
        p.specsPath + "/",
      ]).split("\0")) {
        const [meta, path] = entry.split("\t"),
          [mode, type, sha] = meta.split(" ");
        if (path && type === "blob") blobs.push({ path, mode, sha });
      }
    const edits = (ids: Set<string>) =>
      checkboxEdits(folders, plan, ids, p.specsPath, (path) => {
        const found = blobs.filter(
          (b) => b.path === path || b.path.startsWith(path + "/"),
        );
        if (!found.length) throw Error(`Missing spec file ${path}.`);
        return found;
      });
    return { plan, approvals, unmerged, tip, manual, unticked, edits };
  });
}
