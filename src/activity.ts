import type { GitHub } from "./github.ts";
import { hash } from "./plan.ts";

interface Entry {
  html_url: string;
  user: { login: string } | null;
  body: string | null;
  state?: string;
  path?: string;
  in_reply_to_id?: number;
}
interface OpenedIssue extends Entry {
  number: number;
  title: string;
  created_at: string;
  pull_request?: unknown;
  labels: { name: string }[];
}
interface Seen {
  items: Record<string, string>;
  boundary: number[];
}

function issueOpenings(
  hub: GitHub,
  root: string,
  since: number | undefined,
  previous: number[] | undefined,
) {
  // Created order keeps page one stable between openings. Include ties at
  // the boundary and use state=all so a quick close cannot hide an opening.
  let newest = since ?? 0;
  const priorBoundary = new Set(previous),
    boundary = new Set(previous);
  const openings = new Map<
    number,
    {
      number: number;
      url: string;
      title: string;
      body: string | null;
      labels: string[];
      state?: string;
    }
  >();
  for (let page = 1; ; page++) {
    const rows = hub.api<OpenedIssue[]>(
      `${root}/issues?state=all&sort=created&direction=desc&per_page=100&page=${page}`,
    );
    let finished = false;
    for (const issue of rows) {
      const created = Date.parse(issue.created_at);
      if (created < (since ?? newest)) {
        finished = true;
        break;
      }
      if (created > newest) {
        newest = created;
        boundary.clear();
      }
      if (created === newest) boundary.add(issue.number);
      if (
        since !== undefined &&
        !issue.pull_request &&
        (created > since || !priorBoundary.has(issue.number))
      ) {
        openings.set(issue.number, {
          number: issue.number,
          url: issue.html_url,
          title: issue.title,
          body: issue.body,
          labels: issue.labels.map((l) => l.name),
          state: issue.state,
        });
      }
    }
    if (finished || rows.length < 100) break;
  }
  return {
    newest,
    boundary: [...boundary].sort((a, b) => a - b),
    openedIssues: [...openings.values()],
  };
}

// Advance the caller's cursor only after all pages and targets succeeded.
// Separate watches can consume or replay the same snapshot independently.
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
  const parts = cursor?.split(".");
  if (
    parts &&
    (parts.length !== 3 ||
      parts[0] !== scope ||
      !/^\d{1,15}$/.test(parts[1]) ||
      !/^[a-f0-9]{64}$/.test(parts[2]))
  )
    throw Error("Use the activity cursor from this repository and login.");
  const before = cursor
    ? hub.pollCache.read<Seen>(`activity ${cursor}`)
    : undefined;
  const since = parts ? Number(parts[1]) : undefined;
  const root = `repos/${repo}`;
  const issueNumbers = [...new Set([...issues, ...pulls])].sort(
    (a, b) => a - b,
  );
  const seen: Seen = { items: {}, boundary: [] };
  const changes: {
    kind: string;
    number: number;
    url: string;
    author: string | null;
    body: string | null;
    state?: string;
    path?: string;
    replyTo?: number;
  }[] = [];
  function read(number: number, kind: string, endpoint: string) {
    for (const entry of hub.list<Entry>(`${root}/${endpoint}`)) {
      const item = {
        kind,
        number,
        url: entry.html_url,
        author: entry.user?.login ?? null,
        body: entry.body,
        state: entry.state,
        path: entry.path,
        replyTo: entry.in_reply_to_id,
      };
      const fingerprint = hash(JSON.stringify(item));
      seen.items[item.url] = fingerprint;
      if (before?.items[item.url] !== fingerprint) changes.push(item);
    }
  }
  for (const number of issueNumbers)
    read(number, "comment", `issues/${number}/comments`);
  for (const number of [...new Set(pulls)].sort((a, b) => a - b)) {
    read(number, "review", `pulls/${number}/reviews`);
    read(number, "inline", `pulls/${number}/comments`);
  }
  const { newest, boundary, openedIssues } = issueOpenings(
    hub,
    root,
    since,
    before?.boundary,
  );
  seen.boundary = boundary;
  const next = `${scope}.${newest}.${hash(JSON.stringify(seen))}`;
  hub.pollCache.write(`activity ${next}`, seen);
  return {
    cursor: next,
    resynced: !!cursor && !before,
    changes,
    openedIssues,
  };
}
