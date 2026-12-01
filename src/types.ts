// The shapes of the workspace snapshot every read model works over: its
// tasks, the edges between them, the statuses they may hold and the
// documents they cite. Fields a module does not name stay open (`unknown`),
// so a new field is read with a check, never assumed.

// Where a task's text sits in a document, by line, and the approved text.
export interface SourceRef {
  document: string;
  lineStart?: number;
  lineEnd?: number;
  removed?: boolean;
  key?: string;
  approvedSource?: { text?: string; hash?: string } | null;
  [key: string]: unknown;
}

// What a worker last reported on a task (activity.ts).
export interface Activity {
  owner?: string;
  branch?: string;
  summary?: string;
  leaseId?: string;
  sessionId?: string;
  connection?: { runId?: string } | null;
  [key: string]: unknown;
}

// A task that waits on a task of another spec (spec-dependencies.ts).
export interface SpecDependency {
  spec?: string;
  taskId: string;
  kind: string;
  condition?: string;
  planId?: string;
  [key: string]: unknown;
}

// A labeled pull request, as its task keeps it.
export interface LabeledPull {
  repository: string;
  number: number;
  author: string;
  head: { repository: string; ref: string; sha: string };
  event: { id: string; createdAt: string };
  pushed?: string[];
  runAnyway?: string;
  // The run gate's hold (§D2): why, since when, and when the tick sent its
  // first notice and its one reminder (stalled-work.ts heldPullNotices).
  gate?: {
    reason: string;
    since: string;
    notifiedAt?: string;
    remindedAt?: string;
  };
}
export interface Task {
  id: string;
  title: string;
  status: string;
  scope?: string;
  kind?: string;
  summary?: string;
  nextAction?: string;
  notes?: string;
  tags?: string[];
  owner?: string;
  track?: string;
  epic?: string | null;
  planId?: string;
  needsReview?: boolean;
  planArchived?: boolean;
  decision?: unknown;
  completion?: unknown;
  source?: SourceRef | null;
  sourceReferences?: SourceRef[];
  approvedSource?: { text?: string; hash?: string } | null;
  activity?: Activity | null;
  activityHistory?: Activity[];
  dispatch?: { ready?: boolean; state?: string; reason?: string } | null;
  manual?: boolean;
  // The tasks.md phase heading a spec task sits under.
  phase?: { id: string; title?: string; [key: string]: unknown } | null;
  manualDone?: { choice?: string; at?: string; [key: string]: unknown } | null;
  repository?: string | null;
  repositoryId?: string | null;
  authority?: string;
  route?: string;
  github?: {
    number?: number;
    nodeId?: string;
    url?: string;
    repository?: string;
    // "issue" when someone opened it on GitHub, "design" when a plan did.
    origin?: string;
    // A batch issue's lead task and members.
    batch?: { lead?: string; members?: string[] } | null;
    pullRequests?: {
      number?: number;
      url?: unknown;
      merged?: boolean;
      mergedAt?: unknown;
      [key: string]: unknown;
    }[];
    // A sub-issue link GitHub refused or the cap left out.
    unlinked?: unknown;
    [key: string]: unknown;
  } | null;
  // A tick taken out of tasks.md on the base branch (spec-ticks.ts).
  untick?: { branch: string; at: string } | null;
  // Issue Radar's hold on a GitHub leaf (github-crew.ts).
  crewHold?: { kind?: string; label?: string; number?: number } | null;
  // When every child completed, and which children they were.
  childrenComplete?: { at: string; children: string[] };
  createdAt?: string;
  updatedAt?: string;
  // A labeled issue's task: its issue, and the label event that authorized
  // it (workflow v1 rule 11.2).
  labeledIssue?: {
    repository?: string;
    number?: number;
    event?: { id: string; createdAt: string };
  } | null;
  // A labeled pull request's task (workflow v1 rules 11.5 to 11.14): its
  // pull request, the head branch it lands through, the authorized head,
  // the label event that authorized it, the heads Avoozl pushed there, and
  // the head a person ran anyway past the run gate.
  labeledPull?: LabeledPull | null;
  labelRank?: number;
  // The intake item a task came from (src/app/intake/intake.ts).
  intake?: {
    source: string;
    id: string;
    link: string;
    kind?: string;
    labels: string[];
    snapshotHash: string;
    snapshotTitle: string;
    rule: string | null;
    actor: string | null;
    eventId: string | null;
    by: string;
    confirmedHash?: string;
    confirmedAt?: string;
  };
  intakeHold?: { key: string; actor: string | null; decision: string };
  acceptanceEvidence?: {
    derivedFrom?: string[];
    acceptedBy?: string;
    [key: string]: unknown;
  } | null;
  integration?: {
    commit?: string | null;
    at?: string;
    [key: string]: unknown;
  } | null;
  intakeVerdict?: {
    state?: string;
    issue?: string;
    order?: { actor: string; reason: string; closedAt: string };
    [key: string]: unknown;
  } | null;
  evidence?: string[];
  // The documents a task's worker reads, such as its spec.
  contextDocuments?: string[];
  // Why this task is not a duplicate of each named task.
  distinctFrom?: Record<string, string>;
  specDependencies?: SpecDependency[];
  pendingSpecDependencies?: SpecDependency[];
  [key: string]: unknown;
}

export interface Edge {
  id?: string;
  from: string;
  to: string;
  kind: string;
  condition?: string;
  planId?: string;
  [key: string]: unknown;
}

export interface Status {
  id: string;
  complete?: boolean;
  archived?: boolean;
  [key: string]: unknown;
}

export interface Document {
  path: string;
  hash: string;
  text?: string;
  historical?: boolean;
  plan?: { status?: string; [key: string]: unknown } | null;
  [key: string]: unknown;
}

export interface Snapshot {
  schemaVersion?: number;
  revision?: number;
  tasks: Task[];
  edges: Edge[];
  statuses: Status[];
  documents: Record<string, Document>;
  taskAliases?: Record<string, string>;
  tracks?: { id: string; [key: string]: unknown }[];
  // The workspace's own name and page settings (initializeWorkspace).
  project?: {
    name?: string;
    title?: string;
    pollIntervalMs?: number;
    [key: string]: unknown;
  };
  presentation?: Record<string, unknown>;
  // Saved reports (report.save).
  savedSearches?: { id: string; [key: string]: unknown }[];
  [key: string]: unknown;
}
