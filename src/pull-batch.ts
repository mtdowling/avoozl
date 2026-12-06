import type { CheckSource } from "./policy.ts";

/**
 * One page of a repository's open PRs, each with its head's latest check
 * runs and their apps, its head's latest commit statuses and their
 * creators, its reviews and its mergeable state.
 */
export const OPEN_PULLS = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 25, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id number title url body isDraft createdAt mergeable
        autoMergeRequest { enabledAt }
        mergeQueueEntry { position state }
        stack { number size baseRefName }
        stackEntry { position }
        headRefName headRefOid headRepository { nameWithOwner }
        baseRefName baseRepository { nameWithOwner }
        author { __typename login }
        reviewRequests(first: 100) {
          pageInfo { hasNextPage }
          nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } } }
        }
        reviews(first: 100) {
          pageInfo { hasNextPage }
          nodes { databaseId state submittedAt author { __typename login } commit { oid } }
        }
        commits(last: 1) {
          nodes {
            commit {
              oid
              status { contexts { context state description createdAt targetUrl creator { __typename login } } }
              checkSuites(first: 50) {
                pageInfo { hasNextPage }
                nodes {
                  app { databaseId }
                  checkRuns(first: 100, filterBy: {checkType: LATEST}) {
                    pageInfo { hasNextPage }
                    nodes { databaseId name status conclusion startedAt completedAt }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}`;

type Page = { hasNextPage: boolean };
type Actor = { __typename: string; login: string } | null;
export interface PullNode {
  id: string;
  number: number;
  title: string;
  url: string;
  body: string | null;
  isDraft: boolean;
  createdAt: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  autoMergeRequest: { enabledAt: string | null } | null;
  mergeQueueEntry: { position: number; state: string } | null;
  stack?: { number: number; size: number; baseRefName: string } | null;
  stackEntry?: { position: number } | null;
  headRefName: string;
  headRefOid: string;
  headRepository: { nameWithOwner: string } | null;
  baseRefName: string;
  baseRepository: { nameWithOwner: string };
  author: Actor;
  reviewRequests: {
    pageInfo: Page;
    nodes: { requestedReviewer: Actor | Record<string, never> | null }[];
  };
  reviews: {
    pageInfo: Page;
    nodes: {
      databaseId: number;
      state: string;
      submittedAt: string | null;
      author: Actor;
      commit: { oid: string } | null;
    }[];
  };
  commits: {
    nodes: {
      commit: {
        oid: string;
        status: {
          contexts: {
            context: string;
            state: string;
            description: string | null;
            createdAt: string;
            targetUrl: string | null;
            creator: Actor;
          }[];
        } | null;
        checkSuites: {
          pageInfo: Page;
          nodes: {
            app: { databaseId: number } | null;
            checkRuns: {
              pageInfo: Page;
              nodes: {
                databaseId: number;
                name: string;
                status: string;
                conclusion: string | null;
                startedAt: string | null;
                completedAt: string | null;
              }[];
            };
          }[];
        };
      };
    }[];
  };
}
export interface PullPage {
  repository: {
    pullRequests: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: PullNode[];
    };
  } | null;
}

// GraphQL names a GitHub App's bot without the `[bot]` suffix REST adds.
const login = (a: Actor) =>
  !a ? "ghost" : a.__typename === "Bot" ? `${a.login}[bot]` : a.login;

/** REST list pages of `rows`, keyed as `GitHubApi.paginate` asks for them. */
function pages(
  endpoint: string,
  rows: unknown[],
  wrap: (part: unknown[]) => unknown = (part) => part,
) {
  const out: [string, unknown][] = [],
    separator = endpoint.includes("?") ? "&" : "?";
  for (let page = 1; ; page++) {
    const part = rows.slice((page - 1) * 100, page * 100);
    out.push([`${endpoint}${separator}per_page=100&page=${page}`, wrap(part)]);
    if (part.length !== 100) return out;
  }
}

/**
 * The REST answers that `nodes`, every open PR of `repo`, already hold,
 * keyed by endpoint. `sources` holds each `checkSources` the policy names.
 * A head's statuses list holds only each context's latest status, so it is
 * left out when a latest status comes from a creator some source rejects:
 * an older status from the named creator would still count there (GP4.1).
 * Lists with a further GraphQL page are left out too. The REST statuses
 * list holds every status; the one difference is that `queueAt` sees each
 * context's latest pending status, not its first.
 */
export function restAnswers(
  repo: string,
  nodes: PullNode[],
  sources: Record<string, CheckSource>[],
) {
  const out: [string, unknown][] = [],
    path = `repos/${repo}`;
  const pulls = nodes.map((n) => ({
    number: n.number,
    title: n.title,
    state: "open",
    draft: n.isDraft,
    merged: false,
    merged_at: null,
    merge_commit_sha: null,
    head: {
      ref: n.headRefName,
      sha: n.headRefOid,
      repo: n.headRepository && { full_name: n.headRepository.nameWithOwner },
    },
    base: {
      ref: n.baseRefName,
      repo: { full_name: n.baseRepository.nameWithOwner },
    },
    created_at: n.createdAt,
    user: { login: login(n.author) },
    merged_by: null,
    html_url: n.url,
    requested_reviewers: n.reviewRequests.nodes.flatMap(
      ({ requestedReviewer: r }) =>
        r && "login" in r ? [{ login: login(r as Actor) }] : [],
    ),
    mergeable: n.mergeable === "UNKNOWN" ? null : n.mergeable === "MERGEABLE",
    body: n.body,
    node_id: n.id,
    auto_merge: n.autoMergeRequest,
    merge_queue_entry: n.mergeQueueEntry,
    // SK3.4: the PR's stack, as a REST PR read names it.
    stack:
      n.stack && n.stackEntry
        ? {
            number: n.stack.number,
            position: n.stackEntry.position,
            size: n.stack.size,
            base: { ref: n.stack.baseRefName },
          }
        : null,
  }));
  out.push(...pages(`${path}/pulls?state=open`, pulls));
  for (const base of new Set(pulls.map((p) => p.base.ref)))
    out.push(
      ...pages(
        `${path}/pulls?state=open&base=${encodeURIComponent(base)}`,
        pulls.filter((p) => p.base.ref === base),
      ),
    );
  nodes.forEach((n, i) => {
    // GraphQL answers UNKNOWN for a stale mergeable state that a REST read
    // would compute, so the PR read stays REST then.
    if (!n.reviewRequests.pageInfo.hasNextPage && n.mergeable !== "UNKNOWN")
      out.push([`${path}/pulls/${n.number}`, pulls[i]]);
    if (!n.reviews.pageInfo.hasNextPage)
      out.push(
        ...pages(
          `${path}/pulls/${n.number}/reviews`,
          n.reviews.nodes.map((r) => ({
            id: r.databaseId,
            user: { login: login(r.author) },
            state: r.state,
            commit_id: r.commit?.oid ?? null,
            submitted_at: r.submittedAt,
          })),
        ),
      );
    const head = n.commits.nodes[0]?.commit;
    if (!head || head.oid !== n.headRefOid) return;
    const suites = head.checkSuites;
    if (
      !suites.pageInfo.hasNextPage &&
      suites.nodes.every((s) => !s.checkRuns.pageInfo.hasNextPage)
    ) {
      const runs = suites.nodes.flatMap((s) =>
        s.checkRuns.nodes.map((r) => ({
          id: r.databaseId,
          name: r.name,
          head_sha: head.oid,
          status: r.status.toLowerCase(),
          conclusion: r.conclusion?.toLowerCase() ?? null,
          started_at: r.startedAt,
          completed_at: r.completedAt,
          app: s.app && { id: s.app.databaseId },
        })),
      );
      out.push(
        ...pages(
          `${path}/commits/${head.oid}/check-runs?filter=latest`,
          runs,
          (part) => ({ total_count: runs.length, check_runs: part }),
        ),
      );
    }
    // REST has no status for a context a ruleset only expects.
    const contexts = (head.status?.contexts ?? []).filter(
      (c) => c.state !== "EXPECTED",
    );
    const exact = contexts.every((c) =>
      sources.every((s) => {
        const named = s[c.context];
        return (
          !named ||
          !("creator" in named) ||
          login(c.creator).toLowerCase() === named.creator
        );
      }),
    );
    if (exact)
      out.push(
        ...pages(
          `${path}/commits/${head.oid}/statuses`,
          contexts
            .map((c) => ({
              context: c.context,
              state: c.state.toLowerCase(),
              description: c.description,
              created_at: c.createdAt,
              target_url: c.targetUrl,
              creator: { login: login(c.creator) },
            }))
            .sort((a, b) => b.created_at.localeCompare(a.created_at)),
        ),
      );
  });
  return out;
}
