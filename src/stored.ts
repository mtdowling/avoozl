// IS3: a state comment holds only the fields listed here. A field marked
// "drop" is derived text that a pass rebuilds, so it is left out of the
// comment. Any other field, or a value of the wrong kind, fails the write.
type Kind =
  | "id"
  | "text"
  | "time"
  | "number"
  | "boolean"
  | "login"
  | "url"
  // MQ18.1: a setting that is a word or a number, as `queueCap`.
  | "setting"
  | "drop";
type Shape = Kind | [Shape] | { [field: string]: Shape };
const any = (shape: Shape) => ({ "*": shape });
const approval = {
  sha: "id",
  revision: "id",
  actor: "login",
  via: "id",
  pull: "number",
  at: "time",
  path: "drop",
} as const;
const evidence: Shape = {
  task: "id",
  repository: "id",
  head: "id",
  commit: "id",
  url: "url",
  at: "time",
  base: "id",
  checks: [
    {
      name: "id",
      head: "id",
      at: "time",
      runs: [{ url: "url", startedAt: "time", completedAt: "time" }],
    },
  ],
  reviews: [{ login: "login", head: "id", at: "time", role: "id" }],
  source: "id",
  acceptedBy: "login",
  unmet: ["id"],
  queued: "id",
  member: { url: "url", head: "id" },
};
const repair: Shape = {
  key: "id",
  finding: "drop",
  detail: "drop",
  sources: [
    {
      kind: "id",
      name: "id",
      head: "id",
      url: "url",
      comments: "drop",
      base: "id",
      paths: ["id"],
      tasks: ["id"],
    },
  ],
  head: "id",
  at: "time",
  attempt: "id",
  sent: "boolean",
  closed: "time",
};
// PJ4.2: a board URL to its item ID and the field values a pass last wrote.
const items: Shape = any({ item: "id", values: any("id") });
const phase: Shape = {
  kind: "id",
  since: "time",
  prWaitSince: "time",
  head: "id",
  last: "time",
  owner: "drop",
  next: "drop",
};
// IS3.1: a claim commit, or a release on a task's state, holds a
// generation, IDs, a commit and a time.
export const claimShape: Shape = {
  task: "id",
  generation: "number",
  session: "id",
  attempt: "id",
  start: "id",
  text: "id",
  login: "login",
  branch: "id",
  reason: "id",
  at: "time",
  lead: "id",
  leadGeneration: "number",
};
export const taskShape: Shape = {
  issue: "number",
  issueIntent: "time",
  issueClosed: "boolean",
  history: [{ kind: "id", since: "time", end: "time" }],
  events: any(any("time")),
  ready: "time",
  firstDispatch: "time",
  attempt: {
    assignment: {
      epic: "id",
      task: "id",
      title: "drop",
      acceptance: "drop",
      feedback: "drop",
      commentRule: "drop",
      spec: "id",
      authors: ["id"],
      writes: "drop",
      tracking: "id",
      approval,
      authorities: any(approval),
      destination: {
        repository: "id",
        base: "id",
        checks: ["id"],
        lenses: ["id"],
        reviewers: ["id"],
        reviews: "number",
        reviewRoles: any(["id"]),
        landing: "id",
        method: "id",
        shareTaskText: "boolean",
        publishedHeads: ["id"],
        publication: "id",
        branch: "id",
        // GP4: check names map to an App ID or a status creator's login.
        checkSources: any({ app: "number", creator: "login" }),
        reviewRounds: "number",
        queueJump: "id",
        queueJumpUnblocks: "number",
        queueCap: "setting",
        queueTrain: "number",
        tasksPerPull: "number",
      },
      prerequisites: [evidence],
      stack: { task: "id", branch: "id", head: "id", url: "url" },
      existingHead: "id",
      branch: "id",
      lease: "id",
      generation: "number",
      start: "id",
      attempt: "id",
      issue: "number",
      specIssue: "number",
      lead: "id",
      leadGeneration: "number",
      members: "drop",
    },
    session: "id",
    actor: "login",
    host: "id",
    leaseSha: "id",
    claim: "number",
    claimSha: "id",
    text: "id",
    requested: "time",
    ack: "time",
    run: "id",
    providerDetail: "drop",
    providerWait: "id",
    publishRequests: any("time"),
    published: { number: "number", repo: "id", branch: "id", head: "id" },
    linked: { number: "number", at: "time" },
    under: "number",
    rerequested: "id",
    moved: "id",
    seen: { head: "id", start: "id" },
    prior: { head: "id", start: "id" },
    rebase: "id",
    rebaseConflict: { pair: "id", paths: ["id"] },
    retries: "number",
    repairs: any(repair),
    repair,
    updates: any("time"),
    conflicts: any("time"),
    armed: { head: "id", id: "id", at: "time", number: "number", url: "url" },
    enqueue: {
      head: "id",
      at: "time",
      number: "number",
      url: "url",
      id: "id",
      uuid: "id",
      state: "id",
      detail: "id",
    },
    stackMerge: {
      heads: ["id"],
      head: "id",
      at: "time",
      number: "number",
      url: "url",
      uuid: "id",
      state: "id",
      detail: "id",
    },
    queue: {
      head: "id",
      at: "time",
      number: "number",
      url: "url",
      id: "id",
      dequeued: "time",
      removed: { reason: "id", at: "time" },
    },
    jump: {
      head: "id",
      at: "time",
      reason: "id",
      state: "id",
      dequeued: "time",
      detail: "id",
      back: "id",
    },
    lineAt: "time",
    overCap: { head: "id", at: "time" },
    trainless: "id",
    gate: { head: "id", at: "time", sent: "time" },
    merged: evidence,
    reviews: any("time"),
    restart: "time",
  },
  reassigned: { session: "id", actor: "login", at: "time", reason: "id" },
  released: claimShape,

  phase,
  humanMs: "number",
  incidents: any({ since: "time", published: "time" }),
  finished: evidence,
  handled: any("number"),
  steers: [{ name: "login", url: "url", task: "id" }],
  stopped: { comment: "number", url: "url", at: "time", sent: "time" },
  held: {
    tasks: ["id"],
    at: "time",
    sent: "time",
    ended: "time",
    pull: { number: "number", base: "id" },
    unstack: "number",
  },
  revised: { sent: "time", ended: "time" },
  revisedAt: "time",
  removed: "time",
  resumed: "number",
  projects: { pull: "id", boards: items, replaced: ["id"] },
  rows: any({
    item: "id",
    draft: "id",
    title: "text",
    body: "text",
    values: any("text"),
    archived: "boolean",
  }),
  members: ["id"],
  claiming: "time",
  listed: "time",
  listing: ["id"],
};
type Drops = { [field: string]: true | Drops };
// `shape` with each field named in `drops` left out of the comment.
function without(shape: Shape, drops: Drops): Shape {
  if (typeof shape === "string" || Array.isArray(shape))
    throw Error("Only an object shape has fields to drop.");
  for (const k of Object.keys(drops))
    if (!(k in shape)) throw Error(`No stored field ${k} to drop.`);
  return Object.fromEntries(
    Object.entries(shape).map(([k, s]) => {
      const d = drops[k];
      return [k, d === true ? "drop" : d ? without(s, d) : s];
    }),
  );
}
// IS11.2: a landed task keeps what a later pass, the gate, handoff, health
// and the status report still read: its phase, wait history, issue, landing
// receipt, claim commit, branch, generation, the revisions its claim was
// approved under (§D6), the destination fields health groups by and
// integration matches on, and whether it needed a repair. The rest served
// the attempt while it ran.
export const landedShape = without(taskShape, {
  events: true,
  finished: { base: true },
  attempt: {
    assignment: {
      epic: true,
      tracking: true,
      authors: true,
      approval: true,
      authorities: {
        "*": { sha: true, actor: true, via: true, pull: true, at: true },
      },
      destination: {
        method: true,
        shareTaskText: true,
        publishedHeads: true,
        publication: true,
        branch: true,
        checkSources: true,
        reviewRounds: true,
        queueJump: true,
        queueJumpUnblocks: true,
        queueCap: true,
        queueTrain: true,
        tasksPerPull: true,
      },
      prerequisites: true,
      stack: true,
      existingHead: true,
      start: true,
      attempt: true,
    },
    session: true,
    leaseSha: true,
    run: true,
    providerWait: true,
    publishRequests: true,
    published: true,
    linked: true,
    under: true,
    rerequested: true,
    moved: true,
    seen: true,
    prior: true,
    rebase: true,
    rebaseConflict: true,
    retries: true,
    repairs: true,
    repair: {
      sources: true,
      head: true,
      at: true,
      attempt: true,
      sent: true,
      closed: true,
    },
    updates: true,
    conflicts: true,
    armed: true,
    enqueue: true,
    stackMerge: true,
    queue: true,
    jump: true,
    lineAt: true,
    overCap: true,
    trainless: true,
    gate: true,
    merged: true,
    reviews: true,
    restart: true,
  },
});
export const epicShape: Shape = {
  version: "number",
  epic: "id",
  tracking: "id",
  specIssues: any({
    number: "number",
    intent: "time",
    handled: "number",
    reopened: "id",
    projects: items,
    started: "boolean",
  }),
  tasks: any(taskShape),
  progress: { branch: "id", head: "id", requested: "boolean", armed: "id" },
  activatedAt: "time",
  heartbeat: "time",
  freeze: any("id"),
  integrated: any(evidence),
  integrationRequests: any("id"),
  finalQueue: any({
    head: "id",
    at: "time",
    number: "number",
    uuid: "id",
    state: "id",
    detail: "id",
  }),
  finalLineAt: any("time"),
  rounds: any([{ n: "number", head: "id", tasks: ["id"], receipt: evidence }]),
  syncMerges: any(["id"]),
  syncs: any({
    n: "number",
    into: "id",
    base: "id",
    head: "id",
    done: "boolean",
    conflict: { into: "id", base: "id" },
  }),
  finalWaits: any(phase),
  specPulls: any({ updates: any("time") }),
  completed: "boolean",
  completedTip: "id",
  publicationTask: "id",
  paused: "boolean",
  incident: "id",
  migrated: "time",
  retired: ["id"],
  epicBoard: "id",
  epicBoardUnset: "boolean",
  boardChecks: any("boolean"),
  jumps: any({ login: "login", accepted: "time", refused: "time" }),
  boards: any({
    retry: "time",
    missing: ["id"],
    unresolved: ["id"],
    checked: "time",
    swept: "time",
  }),
  capSamples: any([
    {
      at: "time",
      commit: "id",
      building: "number",
      cap: "number",
      runnerWait: "number",
      execution: "number",
    },
  ]),
  trains: any({
    spec: "id",
    group: "id",
    n: "number",
    repository: "id",
    base: "id",
    branch: "id",
    members: [
      {
        task: "id",
        number: "number",
        url: "url",
        head: "id",
        branch: "id",
        id: "id",
      },
    ],
    heads: "id",
    at: "time",
    head: "id",
    number: "number",
    url: "url",
    id: "id",
    added: "time",
    enqueue: { uuid: "id", state: "id", detail: "id" },
    queued: "time",
    broken: { at: "time", why: "id" },
    landed: "time",
  }),
};
export class StoredField extends Error {
  field: string;
  constructor(field: string, reason: string) {
    super(`Avoozl does not store ${field} in a state comment: ${reason}.`);
    this.field = field;
  }
}
const id = /^[^\p{Cc}]{0,200}$/u,
  // A task row's title, body and values: a body holds line breaks.
  text = /^(?:[^\p{Cc}]|\n){0,2000}$/u,
  login = /^[a-z\d](?:[a-z\d-]{0,38})(?:\[bot\])?$/i,
  time = /^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/;
// The repositories a stored URL may point into: the tracker and every
// destination the record names.
function repositories(value: unknown, into: Set<string>) {
  if (Array.isArray(value)) for (const v of value) repositories(v, into);
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      if (
        ["repository", "repo", "tracking"].includes(k) &&
        typeof v === "string"
      )
        into.add(v.toLowerCase());
      else if (k === "publishedHeads" && Array.isArray(v))
        for (const r of v)
          if (typeof r === "string") into.add(r.toLowerCase());
          else repositories(v, into);
    }
  return into;
}
function scalar(kind: Kind, v: unknown, repos: Set<string>) {
  if (v === null) return true;
  switch (kind) {
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "boolean":
      return typeof v === "boolean";
    case "id":
      return typeof v === "string" && id.test(v);
    case "setting":
      return (
        (typeof v === "string" && id.test(v)) ||
        (typeof v === "number" && Number.isFinite(v))
      );
    case "text":
      return typeof v === "string" && text.test(v);
    case "login":
      return typeof v === "string" && login.test(v);
    case "time":
      return typeof v === "string" && time.test(v) && !isNaN(Date.parse(v));
    case "url": {
      if (typeof v !== "string" || v.length > 2000 || /\s/.test(v))
        return false;
      try {
        const u = new URL(v),
          [owner, name] = u.pathname.split("/").slice(1);
        return (
          u.protocol === "https:" && repos.has(`${owner}/${name}`.toLowerCase())
        );
      } catch {
        return false;
      }
    }
  }
  return false;
}
// A pruning projection drops what a strict one refuses (IS9.1).
function project(
  v: unknown,
  shape: Shape,
  at: string,
  repos: Set<string>,
  prune = false,
): unknown {
  if (v === undefined) return undefined;
  const refuse = (path: string, reason: string) => {
    if (prune) return undefined;
    throw new StoredField(path, reason);
  };
  if (typeof shape === "string")
    return scalar(shape, v, repos)
      ? v
      : refuse(at, `the value is not ${article(shape)}`);
  if (Array.isArray(shape)) {
    if (!Array.isArray(v)) return refuse(at, "the value is not a list");
    return v
      .map((item, i) => project(item, shape[0], `${at}.${i}`, repos, prune))
      .filter((item) => item !== undefined);
  }
  if (!v || typeof v !== "object" || Array.isArray(v))
    return refuse(at, "the value is not an object");
  const out: Record<string, unknown> = {};
  for (const [k, item] of Object.entries(v)) {
    const path = at ? `${at}.${k}` : k,
      field = "*" in shape ? shape["*"] : shape[k];
    if ("*" in shape && !id.test(k)) {
      refuse(path, "the key is not an ID");
      continue;
    }
    if (field === undefined) {
      refuse(path, "the field is not on the allowlist");
      continue;
    }
    if (field === "drop") continue;
    const kept = project(item, field, path, repos, prune);
    if (kept !== undefined) out[k] = kept;
  }
  return out;
}
const article = (kind: Kind) =>
  ({
    id: "an ID of at most 200 characters on one line",
    setting: "a word or a number",
    text: "a text of at most 2000 characters",
    time: "a time",
    number: "a number",
    boolean: "a boolean",
    login: "a GitHub login",
    url: "a URL into the tracker or a destination",
    drop: "stored",
  })[kind];
/** Returns the stored form of a record, or throws StoredField naming the
 * first field that is not on the allowlist. */
export function storable<T>(
  record: T,
  shape: Shape,
  tracker: string,
  at = "",
): T {
  const repos = repositories(record, new Set([tracker.toLowerCase()]));
  return project(record, shape, at, repos) as T;
}
/** IS9.1: the stored form of a record saved before IS3. It keeps only the
 * allowlisted fields and drops everything else. */
export function pruned<T>(record: T, shape: Shape, tracker: string): T {
  const repos = repositories(record, new Set([tracker.toLowerCase()]));
  return project(record, shape, "", repos, true) as T;
}
