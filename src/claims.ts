import type { GitHub } from "./github.ts";
import type { Assignment } from "./state.ts";
export function leasePrefix(a: { lease: string }) {
  return a.lease.slice(0, a.lease.lastIndexOf("/") + 1);
}
export function newestLease(h: GitHub, repo: string, prefix: string) {
  // GitHub returns all matching refs in a single, unpaginated response.
  const refs = h
    .api<{ ref: string; object: { sha: string } }[]>(
      `repos/${repo}/git/matching-refs/heads/${prefix}`,
    )
    .map((r) => ({
      generation: Number(r.ref.slice(`refs/heads/${prefix}`.length)),
      ref: r.ref.slice(11),
      sha: r.object?.sha ?? h.ref(repo, r.ref.slice(11))!,
    }))
    .filter((r) => Number.isSafeInteger(r.generation) && r.generation > 0)
    .sort((a, b) => b.generation - a.generation);
  return refs[0];
}
export function held(h: GitHub, a: Assignment, sha: string) {
  const newest = newestLease(h, a.destination.repository, leasePrefix(a));
  return newest?.ref === a.lease && newest.sha === sha;
}
export function recordedLease(h: GitHub, repo: string, prefix: string) {
  const ref = newestLease(h, repo, prefix);
  if (!ref) return null;
  const commit = h.commit(repo, ref.sha),
    released =
      commit.message.split("\n")[0] ===
      `Release ${prefix.slice("avoozl-lease/".length, -1)} generation ${ref.generation}`;
  const record =
      released && commit.parents.length === 1
        ? h.commit(repo, commit.parents[0].sha)
        : commit,
    lines = record.message.split("\n");
  return {
    ...ref,
    released,
    start: lines.find((l) => l.startsWith("Start: "))?.slice(7),
    title: lines.find((l) => l.startsWith("Task: "))?.slice(6),
    acceptance: lines
      .filter((l) => l.startsWith("Done: "))
      .map((l) => l.slice(6)),
    feedback: lines.filter((l) => l.startsWith("Feedback: ")),
  };
}
export function message(a: Assignment) {
  const gen = a.lease.slice(a.lease.lastIndexOf("/") + 1),
    key = a.branch.slice("avoozl/".length);
  return [
    `Lease ${key} generation ${gen}`,
    "",
    `Start: ${a.start}`,
    `Task: ${a.title}`,
    ...a.acceptance.map((v) => `Done: ${v}`),
    ...(a.feedback ?? []),
    `Attempt: ${a.attempt}`,
    `Approved: ${a.approval.sha}`,
  ].join("\n");
}
