// A fake GitHub for lease tests (workflow rule 15): commits and refs with a
// claim branch and lease commits on them.
export const NOW = Date.parse("2026-11-20T12:00:00Z");
export const hoursAgo = (h: number) =>
  new Date(NOW - h * 3600 * 1000).toISOString();

// A commit the lease fake holds.
type FakeCommit = {
  tree: string;
  parents: string[];
  message: string;
  date: string;
};

// GitHub with commits and refs: claim branches at a base 30 hours old, and
// lease commits on them. New commits are dated `NOW`; a ref moves only as a
// fast-forward.
export function leaseGitHub() {
  const commits = new Map<string, FakeCommit>(),
    refs = new Map<string, string>(),
    moves: string[] = [];
  let made = 0;
  const make = (body: Omit<FakeCommit, "date">, date = hoursAgo(0)) => {
    const sha = `c${++made}`.padEnd(40, "0");
    commits.set(sha, { ...body, date });
    return sha;
  };
  const base = make(
    { tree: "t0", parents: [], message: "Start" },
    hoursAgo(30),
  );
  refs.set("main", base);
  return {
    base,
    commits,
    refs,
    moves,
    // A claim on `task` of the parser spec at the base, with lease 1 of the
    // given age naming `runner`.
    claim(
      task: string,
      {
        runner,
        hours,
        released = false,
        extra = "",
      }: {
        runner: string;
        hours: number;
        released?: boolean;
        // Lines after the `Runner:` line, such as a run's `Member:` blocks.
        extra?: string;
      },
    ) {
      refs.set(`avoozl/parser/${task}`, base);
      refs.set(
        `avoozl-lease/parser/${task}/1`,
        make(
          {
            tree: "t0",
            parents: [base],
            message: `${released ? "Release" : "Lease"} parser/${task} generation 1\n\nStart: ${base}\nTask: ${task}\nRunner: ${runner}${extra}`,
          },
          hoursAgo(hours),
        ),
      );
    },
    async branch(_repository: string, name: string) {
      const sha = refs.get(name);
      if (!sha) throw Object.assign(Error("Branch not found"), { status: 404 });
      return { commit: { sha } };
    },
    async branchesUnder(_repository: string, prefix: string) {
      return [...refs]
        .filter(([name]) => name.startsWith(prefix))
        .map(([name, sha]) => ({ ref: `refs/heads/${name}`, object: { sha } }));
    },
    async commit(_repository: string, sha: string) {
      const commit = commits.get(sha);
      return commit
        ? {
            commit: {
              committer: { date: commit.date },
              message: commit.message,
              tree: { sha: commit.tree },
            },
          }
        : null;
    },
    async createCommit(_repository: string, body: Omit<FakeCommit, "date">) {
      return { sha: make(body) };
    },
    async createBranch(_repository: string, name: string, sha: string) {
      if (refs.has(name))
        throw Object.assign(Error("Reference already exists"), {
          status: 422,
        });
      refs.set(name, sha);
    },
    // The loop pass catches no integration branch up here.
    async compareCommits() {
      return { ahead_by: 0 };
    },
    async mergeBranch() {
      throw Error("No integration branch merges here.");
    },
    async moveBranch(_repository: string, name: string, sha: string) {
      if (!commits.get(sha)?.parents.includes(refs.get(name) ?? ""))
        throw Object.assign(Error("Update is not a fast forward"), {
          status: 422,
        });
      refs.set(name, sha);
      moves.push(name);
    },
  };
}
