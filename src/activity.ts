import type { GitHub } from "./github.ts";
import { hash } from "./plan.ts";

interface DiscussionEntry {
  html_url: string;
  user: { login: string } | null;
  body: string | null;
  state?: string;
  path?: string;
  in_reply_to_id?: number;
}
interface DiscussionChange {
  kind: "comment" | "inline" | "review";
  number: number;
  url: string;
  author: string | null;
  body: string | null;
  state?: string;
  path?: string;
  replyTo?: number;
}
interface RepositoryIssue {
  number: number;
  title: string;
  body: string | null;
  state: string;
  created_at: string;
  html_url: string;
  pull_request?: { html_url: string };
  labels: { name: string }[];
}
interface Opening {
  number: number;
  url: string;
  title: string;
  body: string | null;
  labels: string[];
  state: string;
}
interface Snapshot {
  items: Record<string, string>;
  // IDs already seen in the newest second. GitHub timestamps can tie.
  boundary: number[];
}

function readOpenings(
  hub: GitHub,
  root: string,
  since: number | undefined,
  previous: number[] = [],
) {
  let newest = since ?? 0;
  const known = new Set(previous);
  const boundary = new Set(previous);
  const issues = new Map<number, Opening>();
  const pulls = new Map<number, Opening>();
  const endpoint = `${root}/issues?state=all&sort=created&direction=desc`;
  for (const row of hub.paginate<RepositoryIssue>(endpoint)) {
    const created = Date.parse(row.created_at);
    // On startup only collect the newest second. On resume scan back
    // through the previous boundary, including items already closed.
    if (created < (since ?? newest)) break;
    if (created > newest) {
      newest = created;
      boundary.clear();
    }
    if (created === newest) boundary.add(row.number);
    if (since === undefined || (created === since && known.has(row.number)))
      continue;
    const openings = row.pull_request ? pulls : issues;
    openings.set(row.number, {
      number: row.number,
      url: row.pull_request?.html_url ?? row.html_url,
      title: row.title,
      body: row.body,
      labels: row.labels.map((label) => label.name),
      state: row.state,
    });
  }
  return {
    newest,
    boundary: [...boundary].sort((a, b) => a - b),
    openedIssues: [...issues.values()],
    openedPulls: [...pulls.values()],
  };
}

const uniqueNumbers = (values: number[]) =>
  [...new Set(values)].sort((a, b) => a - b);
function* discussions(
  hub: GitHub,
  root: string,
  issues: number[],
  pulls: number[],
) {
  function* read(
    number: number,
    kind: DiscussionChange["kind"],
    endpoint: string,
  ): Generator<DiscussionChange> {
    for (const entry of hub.list<DiscussionEntry>(`${root}/${endpoint}`)) {
      if (kind === "review" && entry.state === "PENDING") continue;
      yield {
        kind,
        number,
        url: entry.html_url,
        author: entry.user?.login ?? null,
        body: entry.body,
        state: entry.state,
        path: entry.path,
        replyTo: entry.in_reply_to_id,
      };
    }
  }
  for (const number of uniqueNumbers([...issues, ...pulls]))
    yield* read(number, "comment", `issues/${number}/comments`);
  for (const number of uniqueNumbers(pulls)) {
    yield* read(number, "review", `pulls/${number}/reviews`);
    yield* read(number, "inline", `pulls/${number}/comments`);
  }
}

function cursorTime(cursor: string, scope: string) {
  const match = /^([a-f0-9]{20})\.(\d{1,15})\.([a-f0-9]{64})$/.exec(cursor);
  if (match?.[1] !== scope)
    throw Error("Use the activity cursor from this repository and login.");
  return Number(match[2]);
}

// Advance only after every page succeeds. The caller can replay a cursor
// until the host has delivered all changes.
export function activity(
  hub: GitHub,
  repo: string,
  issues: number[],
  pulls: number[],
  cursor?: string,
) {
  const scope = hash(
    `${repo.toLowerCase()}/${hub.login().toLowerCase()}`,
  ).slice(0, 20);
  const since = cursor === undefined ? undefined : cursorTime(cursor, scope);
  const cached = cursor
    ? hub.pollCache.read<Snapshot>(`activity ${cursor}`)
    : undefined;
  const before =
    cached?.items && Array.isArray(cached.boundary) ? cached : undefined;
  const root = `repos/${repo}`;
  const items: Snapshot["items"] = {};
  const changes = new Map<string, DiscussionChange>();
  for (const item of discussions(hub, root, issues, pulls)) {
    const fingerprint = hash(JSON.stringify(item));
    items[item.url] = fingerprint;
    if (before?.items[item.url] === fingerprint) changes.delete(item.url);
    else changes.set(item.url, item);
  }
  const { newest, boundary, openedIssues, openedPulls } = readOpenings(
    hub,
    root,
    since,
    before?.boundary,
  );
  // Page order can shift while a collection is paginated. Identical data
  // keeps the supplied cursor (including cursors made by older versions).
  let next = cursor;
  if (
    next === undefined ||
    !before ||
    changes.size ||
    openedIssues.length ||
    openedPulls.length ||
    Object.keys(items).length !== Object.keys(before.items).length
  ) {
    const snapshot: Snapshot = { items, boundary };
    next = `${scope}.${newest}.${hash(JSON.stringify(snapshot))}`;
    hub.pollCache.write(`activity ${next}`, snapshot);
  }
  return {
    cursor: next,
    resynced: !!cursor && !before,
    changes: [...changes.values()],
    openedIssues,
    openedPulls,
  };
}
