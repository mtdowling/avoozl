import { execFileSync } from "node:child_process";
import { PollCache } from "./poll-cache.ts";
import type { Destination } from "./policy.ts";
export interface Commit {
  sha: string;
  message: string;
  tree: { sha: string };
  parents: { sha: string }[];
}
export interface Issue {
  number: number;
  body: string | null;
  state: string;
  user: { login: string };
  assignees: { login: string }[];
  labels: { name: string }[];
  pull_request?: unknown;
  html_url: string;
}
interface Pull {
  number: number;
  state: string;
  draft: boolean;
  merged: boolean;
  merged_at: string | null;
  merge_commit_sha: string | null;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
  created_at: string;
  user: { login: string };
  html_url: string;
  requested_reviewers: { login: string }[];
}
interface Review {
  user: { login: string };
  state: string;
  commit_id: string;
  submitted_at: string;
  id: number;
}
export interface RepairSource {
  comments?: string[];
  kind: "review" | "check";
  name: string;
  head: string;
  url: string;
}
export interface CheckEvidence {
  name: string;
  head: string;
  at: string | null;
  runs?: {
    url: string;
    startedAt: string | null;
    completedAt: string | null;
  }[];
}
export interface PullFact {
  sources?: RepairSource[];
  number: number;
  url: string;
  head: string;
  baseHead?: string;
  checkEvidence?: CheckEvidence[];
  reviewEvidence?: { login: string; head: string; at: string; role?: string }[];
  created: string;
  merged: string | null;
  commit: string | null;
  incorporated: boolean;
  contained: boolean;
  open: boolean;
  draft: boolean;
  missing: string[];
  failed: string[];
  reviewed: boolean;
  reviewers: string[];
  changes: boolean;
  queueAt: string | null;
  startAt: string | null;
  finishAt: string | null;
  reviewAt: string | null;
}
export class SetupNeeded extends Error {
  kind: "github-cli" | "github-login" | "tracker-policy";
  constructor(kind: SetupNeeded["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}
function parseResponse(raw: string) {
  const boundary = /\r?\n\r?\n/.exec(raw);
  const header = boundary ? raw.slice(0, boundary.index) : raw;
  const text = boundary ? raw.slice(boundary.index + boundary[0].length) : "";
  const [statusLine, ...fields] = header.split(/\r?\n/);
  const status = Number(/^HTTP\/[\d.]+ (\d{3})/.exec(statusLine)?.[1]);
  const headers = new Map(
    fields.map((line) => {
      const separator = line.indexOf(":");
      return [
        line.slice(0, separator).toLowerCase(),
        line.slice(separator + 1).trim(),
      ];
    }),
  );
  return { status, headers, text };
}
export class GitHub {
  private cache?: PollCache;
  private viewer?: string;
  constructor(cache?: PollCache) {
    this.cache = cache;
  }
  get pollCache() {
    return (this.cache ??= new PollCache());
  }

  gh(args: string[], input?: unknown) {
    try {
      return execFileSync("gh", args, {
        input: input === undefined ? undefined : JSON.stringify(input),
        stdio: ["pipe", "pipe", "pipe"],
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        timeout: 60000,
      }).trim();
    } catch (err) {
      const e = err as NodeJS.ErrnoException & {
        stderr?: string;
        stdout?: string;
        status?: number;
      };
      const message = String(e.stderr || e.message).trim();
      if (e.code === "ENOENT")
        throw new SetupNeeded(
          "github-cli",
          "Avoozl needs the GitHub CLI (gh) on PATH.",
        );
      if (e.status === 4 || /\bHTTP 401\b/.test(message))
        throw new SetupNeeded(
          "github-login",
          "Avoozl needs a working GitHub login. Sign in with gh auth login.",
        );
      throw Object.assign(new Error(message), {
        response: e.stdout?.toString(),
      });
    }
  }
  api<T>(endpoint: string, method = "GET", body?: unknown): T {
    const key =
      method === "GET" && body === undefined
        ? `GET ${this.login()} ${endpoint}`
        : undefined;
    const cache = this.pollCache;
    const previousDelay = cache.checkLimit(Date.now());
    const cached = key
      ? cache.read<{ etag: string; value: T }>(key)
      : undefined;
    const args = ["api", "--include", "-X", method, endpoint];
    if (cached) args.push("-H", `If-None-Match: ${cached.etag}`);
    if (body !== undefined) args.push("--input", "-");
    let raw: string, failure: unknown;
    try {
      raw = this.gh(args, body);
    } catch (error) {
      raw = (error as { response?: string }).response || "";
      failure = error;
    }
    const { status, headers, text } = parseResponse(raw);
    cache.observeLimit(status, headers, text, failure, previousDelay);
    if (status === 304 && cached) return cached.value;
    if (failure) throw failure;
    if (!(status >= 200 && status < 300))
      throw Error(`Unexpected GitHub HTTP status for ${endpoint}.`);
    const value = JSON.parse(text || "null") as T;
    const etag = headers.get("etag");
    if (key && etag && etag !== cached?.etag) cache.write(key, { etag, value });
    return value;
  }
  optional<T>(endpoint: string): T | null {
    try {
      return this.api<T>(endpoint);
    } catch (e) {
      if (/HTTP 404\b/.test(String(e))) return null;
      throw e;
    }
  }
  list<T>(endpoint: string, key?: string): T[] {
    const out: T[] = [];
    for (let page = 1; ; page++) {
      const part = this.api<T[] | Record<string, T[]>>(
        `${endpoint}${endpoint.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
      );
      const rows = Array.isArray(part) ? part : part[key!];
      out.push(...rows);
      if (rows.length < 100) return out;
    }
  }
  ref(repo: string, branch: string) {
    return (
      this.optional<{ object: { sha: string } }>(
        `repos/${repo}/git/ref/heads/${branch}`,
      )?.object.sha ?? null
    );
  }
  commit(repo: string, sha: string) {
    return this.api<Commit>(`repos/${repo}/git/commits/${sha}`);
  }
  newCommit(repo: string, tree: string, parents: string[], message: string) {
    return this.api<Commit>(`repos/${repo}/git/commits`, "POST", {
      tree,
      parents,
      message,
    }).sha;
  }
  createRef(repo: string, branch: string, sha: string) {
    this.api(`repos/${repo}/git/refs`, "POST", {
      ref: `refs/heads/${branch}`,
      sha,
    });
  }
  compare(repo: string, ancestor: string, tip: string) {
    if (ancestor === tip) return true;
    const result = this.api<{ status: string }>(
      `repos/${repo}/compare/${ancestor}...${tip}`,
    );
    return result.status === "ahead" || result.status === "identical";
  }
  login(): string {
    if (this.viewer) return this.viewer;
    const result = this.api<{ data: { viewer: { login: string } } }>(
      "graphql",
      "POST",
      { query: "query { viewer { login } }" },
    );
    const login = result.data?.viewer?.login;
    if (!login)
      throw Error("GitHub did not identify the authenticated account.");
    this.viewer = login;
    return login;
  }
  writer(repo: string, login: string) {
    const data = this.optional<{
      permission: string;
      user?: { permissions?: { push: boolean } };
    }>(`repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`);
    return (
      data?.user?.permissions?.push === true ||
      ["admin", "maintain", "write"].includes(data?.permission ?? "")
    );
  }
  stopped(repo: string, issue: Issue) {
    if (issue.labels.some((l) => l.name === "avoozl:stopped")) return true;
    let stopped = false;
    const events = this.list<{
      event: string;
      label?: { name: string };
      actor: { login: string } | null;
    }>(`repos/${repo}/issues/${issue.number}/events`);
    for (const e of events) {
      if (e.label?.name !== "avoozl:stopped" || !e.actor) continue;
      if (
        (e.event === "labeled" || e.event === "unlabeled") &&
        this.writer(repo, e.actor.login)
      )
        stopped = e.event === "labeled";
    }
    return stopped;
  }
  trackingIssue(
    repo: string,
    marker: string,
    known?: number,
  ): Issue | undefined {
    const trusted = (i: Issue) =>
      !i.pull_request &&
      i.body?.split(/\r?\n/).includes(marker) &&
      this.writer(repo, i.user.login);
    if (known) {
      const issue = this.api<Issue>(`repos/${repo}/issues/${known}`);
      if (!trusted(issue))
        throw Error(`Tracking marker or author changed on issue #${known}.`);
      return issue;
    }
    const key = marker.slice(5, -4),
      query = encodeURIComponent(`repo:${repo} is:issue in:body "${key}"`),
      endpoint = `search/issues?q=${query}&sort=created&order=asc&per_page=100`;
    for (let page = 1; page <= 10; page++) {
      const result = this.api<{
        items: Issue[];
        incomplete_results: boolean;
        total_count: number;
      }>(`${endpoint}&page=${page}`);
      const match = result.items.find(trusted);
      if (match) return match;
      if (result.incomplete_results)
        throw Error("GitHub returned incomplete tracking issue results.");
      if (page * 100 >= result.total_count) return undefined;
    }
    throw Error(
      `Tracking issue search exceeds GitHub's result limit for ${key}.`,
    );
  }
  openIssue(repo: string, title: string, body: string, assignees: string[]) {
    return this.api<Issue>(`repos/${repo}/issues`, "POST", {
      title,
      body,
      assignees,
    });
  }
  updateIssue(repo: string, number: number, fields: Record<string, unknown>) {
    return this.api<Issue>(`repos/${repo}/issues/${number}`, "PATCH", fields);
  }
  mergedPull(
    repo: string,
    sha: string,
    base: string,
    hint?: number,
    mergeCommit = false,
  ) {
    const pulls = this.list<{ number: number }>(
      `repos/${repo}/commits/${sha}/pulls`,
    );
    // A newly merged PR can be absent from GitHub's commit index. A title
    // supplies a lookup hint only. GitHub must verify the exact merge SHA.
    const indexed = new Set(pulls.map((p) => p.number));
    if (!indexed.size && hint) pulls.push({ number: hint });
    if (!pulls.length && mergeCommit) {
      const closed = this.list<Pull>(
        `repos/${repo}/pulls?state=closed&base=${encodeURIComponent(base)}`,
      );
      pulls.push(
        ...closed.filter((p) => p.merged_at && p.merge_commit_sha === sha),
      );
    }
    for (const { number } of pulls) {
      const p = this.optional<
        Pull & {
          merged_by: { login: string; type: string } | null;
          commits: number;
        }
      >(`repos/${repo}/pulls/${number}`);
      if (
        p?.merged &&
        (indexed.has(number) || p.merge_commit_sha === sha) &&
        p.merged_at &&
        p.merge_commit_sha &&
        p.base.ref === base &&
        p.base.repo.full_name.toLowerCase() === repo.toLowerCase()
      )
        return {
          sha: p.merge_commit_sha,
          at: p.merged_at,
          number,
          merger: p.merged_by,
          head: p.head.sha,
          commits: p.commits,
        };
    }
    return null;
  }
  manualSigner(
    repo: string,
    pull: NonNullable<ReturnType<GitHub["mergedPull"]>>,
    allowed: string[],
    runner: string,
  ) {
    const eligible = (user: { login: string; type: string } | null) =>
      user?.type === "User" &&
      user.login.toLowerCase() !== runner.toLowerCase() &&
      (!allowed.length ||
        allowed.some(
          (login) => login.toLowerCase() === user.login.toLowerCase(),
        ));
    if (eligible(pull.merger)) return true;
    const reviews = this.list<
      Review & { user: { login: string; type: string } }
    >(`repos/${repo}/pulls/${pull.number}/reviews`);
    const latest = new Map<string, string>();
    for (const r of reviews) {
      if (
        r.commit_id === pull.head &&
        Date.parse(r.submitted_at) <= Date.parse(pull.at) &&
        eligible(r.user) &&
        ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)
      )
        latest.set(r.user.login, r.state);
    }
    return [...latest].some(
      ([login, state]) =>
        state === "APPROVED" &&
        (allowed.length > 0 || this.writer(repo, login)),
    );
  }
  strictBase(repo: string, base: string) {
    const branch = encodeURIComponent(base),
      classic = this.optional<{
        required_status_checks?: { strict: boolean };
        enforce_admins?: { enabled: boolean };
      }>(`repos/${repo}/branches/${branch}/protection`);
    if (
      classic?.required_status_checks?.strict &&
      classic.enforce_admins?.enabled
    )
      return true;
    // Active rules apply to the branch. Refuse automatic merge if the actor can bypass a ruleset.
    const rules = this.list<{
      type: string;
      ruleset_id: number;
      parameters?: { strict_required_status_checks_policy: boolean };
    }>(`repos/${repo}/rules/branches/${branch}`);
    return rules.some(
      (r) =>
        r.type === "required_status_checks" &&
        r.parameters?.strict_required_status_checks_policy &&
        this.api<{ bypass_actors?: unknown[] }>(
          `repos/${repo}/rulesets/${r.ruleset_id}?includes_parents=true`,
        ).bypass_actors?.length === 0,
    );
  }
  published(d: Destination, url: string) {
    const match =
      /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)$/.exec(url);
    if (!match || match[1].toLowerCase() !== d.repository.toLowerCase())
      throw Error("Published PR names a different destination.");
    const p = this.api<Pull>(`repos/${d.repository}/pulls/${match[2]}`),
      repo = p.head.repo?.full_name;
    if (
      !repo ||
      !(d.publishedHeads.length ? d.publishedHeads : [d.repository]).some(
        (n) => n.toLowerCase() === repo.toLowerCase(),
      ) ||
      p.base.ref !== d.base ||
      p.base.repo.full_name.toLowerCase() !== d.repository.toLowerCase()
    )
      throw Error(
        "Published PR is outside the configured source or destination.",
      );
    return { number: p.number, repo, branch: p.head.ref, head: p.head.sha };
  }
  observe(
    d: Destination,
    branch: string,
    start: string,
    binding?: { number: number; repo: string; branch: string; head: string },
  ): PullFact | null {
    const repo = d.repository,
      base = d.base,
      path = `repos/${repo}`,
      owner = repo.split("/")[0];
    const candidates = binding
      ? [{ number: binding.number }]
      : this.list<Pull>(
          `${path}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&base=${encodeURIComponent(base)}`,
        ).filter(
          (p) =>
            p.head.ref === branch &&
            p.head.repo?.full_name.toLowerCase() === repo.toLowerCase() &&
            p.base.ref === base &&
            p.base.repo.full_name.toLowerCase() === repo.toLowerCase(),
        );
    if (!candidates.length) return null;
    if (candidates.length !== 1)
      throw Error(`Multiple PRs claim ${repo}:${branch}.`);
    const p = this.api<Pull>(`${path}/pulls/${candidates[0].number}`),
      head = p.head.sha;
    if (
      p.head.ref !== (binding?.branch ?? branch) ||
      p.head.repo?.full_name.toLowerCase() !==
        (binding?.repo ?? repo).toLowerCase() ||
      p.base.ref !== base ||
      p.base.repo.full_name.toLowerCase() !== repo.toLowerCase()
    )
      throw Error("PR destination changed during observation.");
    const runs = this.list<{
      name: string;
      head_sha: string;
      status: string;
      conclusion: string | null;
      started_at: string | null;
      completed_at: string | null;
      id: number;
    }>(`${path}/commits/${head}/check-runs?filter=latest`, "check_runs").filter(
      (r) => r.head_sha === head && d.checks.includes(r.name),
    );
    const statuses = this.list<{
      context: string;
      state: string;
      created_at: string;
    }>(`${path}/commits/${head}/statuses`);
    const sources: RepairSource[] = [];
    const checkEvidence: CheckEvidence[] = [];
    const runUrl = (id: number) => `https://github.com/${repo}/runs/${id}`;
    const missing: string[] = [],
      failed: string[] = [];
    for (const key of d.checks) {
      const found = runs.filter((r) => r.name === key),
        status = statuses.find((s) => s.context === key);
      const observations = [
        ...found.map((r) => ({
          state: r.status === "completed" ? r.conclusion : "pending",
          url: runUrl(r.id),
        })),
        ...(status
          ? [{ state: status.state, url: `${p.html_url}/checks?sha=${head}` }]
          : []),
      ];
      const failures = observations.filter(
          (o) => !["pending", "success", null].includes(o.state),
        ),
        states = observations.map((o) => o.state);
      if (failures.length) {
        failed.push(key);
        for (const { url } of failures)
          sources.push({ kind: "check", name: key, head, url });
      } else if (
        !states.length ||
        states.some((s) => s !== "success") ||
        (p.merged_at &&
          [
            ...found.map((r) => r.completed_at),
            ...(status ? [status.created_at] : []),
          ].some((t) => !t || t > p.merged_at!))
      )
        missing.push(key);
      else
        checkEvidence.push({
          name: key,
          head,
          at: found[0]?.completed_at ?? status?.created_at ?? null,
          runs: found.map((r) => ({
            url: runUrl(r.id),
            startedAt: r.started_at ?? null,
            completedAt: r.completed_at ?? null,
          })),
        });
    }
    const reviews = this.list<Review>(`${path}/pulls/${p.number}/reviews`).sort(
        (a, b) => a.id - b.id,
      ),
      latest = new Map<string, Review>();
    for (const r of reviews) {
      const login = r.user.login.toLowerCase();
      if (
        ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state) &&
        (!p.merged_at || r.submitted_at <= p.merged_at) &&
        login !== p.user.login.toLowerCase() &&
        this.writer(repo, login)
      )
        latest.set(login, r);
    }
    const requests = [...latest.values()].filter(
      (r) => r.state === "CHANGES_REQUESTED",
    );
    for (const review of requests) {
      const comments = this.list<{ id: number }>(
        `${path}/pulls/${p.number}/reviews/${review.id}/comments`,
      );
      sources.push({
        kind: "review",
        name: review.user.login,
        head: review.commit_id,
        url: `${p.html_url}#pullrequestreview-${review.id}`,
        ...(comments.length
          ? {
              comments: comments.map(
                (comment) => `${p.html_url}#discussion_r${comment.id}`,
              ),
            }
          : {}),
      });
    }
    const eligible = [...latest.values()].filter(
      (r) =>
        r.state === "APPROVED" &&
        r.commit_id === head &&
        (!d.reviewers.length ||
          d.reviewers.some(
            (n) => n.toLowerCase() === r.user.login.toLowerCase(),
          )),
    );
    const baseHead = this.ref(repo, base);
    if (!baseHead) throw Error(`Missing destination ${repo}:${base}.`);
    const merged = p.merged_at ? p.merge_commit_sha : null,
      previous = merged ? this.commit(repo, merged).parents[0]?.sha : baseHead;
    const times = (a: (string | null)[]) =>
      a.filter((s): s is string => !!s).sort();
    return {
      number: p.number,
      url: p.html_url,
      head,
      baseHead: previous,
      checkEvidence,
      reviewEvidence: eligible.map((r) => ({
        login: r.user.login,
        role: Object.entries(d.reviewRoles).find(([, names]) =>
          names.includes(r.user.login.toLowerCase()),
        )?.[0],
        head: r.commit_id,
        at: r.submitted_at,
      })),
      created: p.created_at,
      merged: p.merged_at,
      commit: merged,
      incorporated:
        head !== start &&
        !!previous &&
        this.compare(repo, start, head) &&
        this.compare(repo, previous, head),
      contained: !!merged && this.compare(repo, merged, baseHead),
      open: p.state === "open",
      draft: p.draft,
      missing,
      failed,
      reviewed:
        eligible.length >= d.reviews &&
        Object.values(d.reviewRoles).every((names) =>
          eligible.some((r) => names.includes(r.user.login.toLowerCase())),
        ),
      sources,
      changes: requests.length > 0,
      reviewers: p.requested_reviewers.map((r) => r.login),
      queueAt:
        times(
          statuses
            .filter(
              (s) => d.checks.includes(s.context) && s.state === "pending",
            )
            .map((s) => s.created_at),
        )[0] ?? null,
      startAt: times(runs.map((r) => r.started_at))[0] ?? null,
      finishAt: times(runs.map((r) => r.completed_at)).at(-1) ?? null,
      reviewAt: times(eligible.map((r) => r.submitted_at)).at(-1) ?? null,
    };
  }
  merge(d: Destination, p: PullFact) {
    const result = this.api<{ merged: boolean; message: string }>(
      `repos/${d.repository}/pulls/${p.number}/merge`,
      "PUT",
      {
        sha: p.head,
        merge_method: d.method,
        commit_title: `Land PR #${p.number}`,
        commit_message: "",
      },
    );
    if (!result.merged) throw Error(result.message);
  }
}
