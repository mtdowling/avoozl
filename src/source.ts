import { checkboxEdits } from "./progress.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SPEC_NAME } from "./spec/specs-path.ts";
import { SPEC_TEXT, specTasks } from "./spec/spec-tasks.ts";
import { specItems } from "./spec/items.ts";
import { Ledger, type Evidence } from "./state.ts";
import type { SpecFolder } from "./spec/folders.ts";
import { compile, epicRoots, revision } from "./plan.ts";
import { GitHub } from "./github.ts";
import { target, type Policy } from "./policy.ts";
export interface Approval {
  sha: string;
  revision: string;
  actor: string;
  via: string;
  pull: number;
  at: string;
}
export function git(root: string, args: string[]) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
  });
}
// Read an existing complete checkout when it contains the observed tip. A shallow CI
// checkout needs full first-parent history. Keep the temporary object store private.
export function withHistory<T>(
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
  const dir = mkdtempSync(join(tmpdir(), "avoozl-epic-"));
  try {
    git(dir, ["init", "--bare", "--quiet"]);
    git(dir, [
      "-c",
      "credential.helper=",
      "-c",
      "credential.helper=!gh auth git-credential",
      "fetch",
      "--quiet",
      "--no-tags",
      `https://github.com/${repo}.git`,
      `refs/heads/${branch}`,
    ]);
    git(dir, ["cat-file", "-e", `${tip}^{commit}`]);
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
export class Source {
  constructor(readonlyRoot: string, readonlyPath: string) {
    this.root = readonlyRoot;
    this.path = readonlyPath;
  }
  root: string;
  path: string;
  folders(sha: string, only?: string) {
    const prefix = this.path + "/",
      paths = only ? [`${prefix}${only}.md`, `${prefix}${only}/`] : [prefix];
    const result = new Map<string, SpecFolder>();
    const entries = git(this.root, ["ls-tree", "-rz", sha, "--", ...paths])
      .split("\0")
      .filter(Boolean);
    const blobs: { folder: SpecFolder; file: string; oid: string }[] = [];
    for (const entry of entries) {
      const [meta, filePath] = entry.split("\t"),
        [mode, type, oid] = meta.split(" ");
      if (type !== "blob" || !["100644", "100755"].includes(mode)) continue;
      const parts = filePath.slice(prefix.length).split("/"),
        flat = parts.length === 1,
        file = parts.at(-1)!,
        name = flat ? file.replace(/\.md$/, "") : parts[0];
      if (parts.length > 2 || !SPEC_NAME.test(name) || !SPEC_TEXT.test(file))
        continue;
      let f = result.get(name);
      if (f && Boolean(f.flat) !== flat)
        throw Error(`Spec ${name} exists in both layouts.`);
      if (!f) {
        f = { name, exists: true, flat, files: {} };
        result.set(name, f);
      }
      blobs.push({ folder: f, file, oid });
    }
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
    const prefix = `${this.path}/${name}`;
    return git(this.root, [
      "rev-list",
      "--first-parent",
      tip,
      "--",
      prefix + "/",
      prefix + ".md",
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

  approval(
    hub: GitHub,
    repo: string,
    p: Policy,
    tip: string,
    spec: SpecFolder,
  ): Approval | null {
    const expected = revision(spec);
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
        return landed && revision(landed) === expected
          ? {
              sha: pull.sha,
              revision: expected,
              actor: pull.merger?.login ?? "GitHub",
              via: "merged PR",
              pull: pull.number,
              at: pull.at,
            }
          : null;
      }
    }
    return null;
  }
}
function withSpecs<T>(
  root: string,
  repo: string,
  p: Policy,
  hub: GitHub,
  read: (source: Source, tip: string, folders: Map<string, SpecFolder>) => T,
) {
  const tip = hub.ref(repo, p.specsBranch);
  if (!tip) throw Error("Specs branch is missing.");
  return withHistory(root, repo, p.specsBranch, tip, (dir) => {
    const source = new Source(dir, p.specsPath);
    return read(source, tip, source.folders(tip));
  });
}
export function mergedEpics(
  root: string,
  repo: string,
  p: Policy,
  hub: GitHub,
) {
  return withSpecs(root, repo, p, hub, (source, tip, folders) => {
    return epicRoots([...folders.values()]).filter((name) => {
      const { sha, state } = new Ledger(hub, repo, name).read();
      if (
        state.completed &&
        state.completedTip &&
        hub.compare(repo, state.completedTip, tip)
      ) {
        if (state.completedTip === tip) return false;
        const changed = git(source.root, [
          "diff",
          "--name-only",
          state.completedTip,
          tip,
          "--",
          p.specsPath + "/",
        ]);
        if (!changed) return false;
      }
      return !!sha || !!source.approval(hub, repo, p, tip, folders.get(name)!);
    });
  });
}
export function loadApproved(
  root: string,
  repo: string,
  p: Policy,
  name: string,
  hub: GitHub,
) {
  return withSpecs(root, repo, p, hub, (source, tip, folders) => {
    const dir = source.root,
      plan = compile(name, [...folders.values()]),
      approvals: Record<string, Approval | null> = {};
    for (const n of plan.specs) {
      const f = folders.get(n);
      approvals[n] = f ? source.approval(hub, repo, p, tip, f) : null;
    }
    const manual: Record<string, Evidence> = Object.create(null);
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
      });
    }
    const modes = new Map<string, string>();
    if (p.progress === "pull")
      for (const entry of git(dir, [
        "ls-tree",
        "-rz",
        tip,
        "--",
        p.specsPath + "/",
      ]).split("\0")) {
        const [meta, name] = entry.split("\t");
        if (name) modes.set(name, meta.split(" ")[0]);
      }
    const edits = (ids: Set<string>) =>
      checkboxEdits(folders, plan, ids, p.specsPath, (path) => {
        const mode = modes.get(path);
        if (!mode) throw Error(`Missing spec file ${path}.`);
        return mode;
      });
    return { plan, approvals, tip, manual, edits };
  });
}
