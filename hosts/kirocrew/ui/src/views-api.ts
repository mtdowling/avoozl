// Calls and pure helpers for the Graph, Delivery and Conflicts views. All three
// are read-only operations on the app backend. Keep this module free of JSX and
// runtime imports so node can test it directly.
import type { AppApi } from '@kirocrew/app-sdk'
import { COMMAND_PATH } from './workspace-api.ts'
import type { HighRiskStep } from './settings-api.ts'
import type { WorkerState } from '../../../../src/app/delivery/worker-state.ts'

// A task's owner as every view reports it (R28.5).
export interface TaskOwner {
  authority?: string
  issue?: { number: number | null; url: string | null; repository: string | null } | null
}

// A requirement or design ref on a tasks.md item (Requirement 115): the ref
// as written, the spec file it names, and the line it is on, or null when
// it names nothing.
export interface TaskRef {
  kind: 'requirement' | 'design'
  ref: string
  file: string
  line: number | null
}

export interface GraphTask extends TaskOwner {
  id: string
  title: string
  // Its requirement and design refs, in tasks.md order.
  refs?: TaskRef[]
  // Its plan's epic, across plans (Requirement 59.2); null is No epic.
  epic: string | null
  // The stored plan it came from; older backends omit it.
  planId?: string | null
  // The spec folder its source reference names (graph.view).
  spec?: string | null
  // Its phase inside the plan; null is No phase.
  phase?: { id: string; title: string } | null
  // The level's group, set by groupGraph (graph-layout.ts) for drawing.
  group?: string | null
  // Its place in the tick's dispatch order; older backends omit it.
  order?: number
  kind: 'package' | 'leaf'
  authority: string
  route: string
  completion: string
  repository: string | null
  status: string | null
  complete: boolean
  ready: boolean
  // The task's delivery stages. These describe execution inside a node, not
  // dependency edges between nodes. Older backends omit them.
  execution?: {
    id: 'worker' | 'checks' | 'review' | 'land'
    label: string
    state: 'waiting' | 'running' | 'needs-you' | 'done' | 'failed' | 'skipped'
  }[]
  // The batch issue it shares (an ID in `Graph.batches`), or null. Older
  // backends omit it.
  batch?: string | null
  // One drawing state; older backends omit it (see nodeState).
  state?: 'ready' | 'running' | 'waiting' | 'needs-you' | 'done' | 'deferred' | 'draft'
  // A task of a spec not approved yet (graph.view's `drafts`): its spec and
  // the spec's plan state, 'not stored' when it was never stored.
  draft?: { spec: string; status: string } | null
  // Waits for review because its own plan text changed (or it is new).
  review?: boolean
  decision: string | null
  // Status review with no session, run or delivery behind it: set by hand.
  handSetReview?: boolean
  // Which status it has with no live session: 'review' or 'running'.
  noSession?: 'review' | 'running' | null
  nextAction?: string | null
  // The archived plan this task belongs to (plan.archive), or null.
  planArchived?: string | null
  // Epic context its last session got: the chip's words, sources and items.
  epicContext?: { label: string; sources: string[]; items: string } | null
  issue: { number: number | null; url: string | null; repository: string | null } | null
  // A step only a person does (R61.11); `needsYou.manual` once it waits for
  // one. Older backends omit them.
  manual?: boolean
  needsYou?: { reason: string; manual?: boolean } | null
}

export interface GraphEdge {
  from: string
  to: string
  kind: string
  condition: string | null
  blocking: boolean
  satisfied: boolean
}

export interface GraphPlan {
  id: string
  title: string
  spec: string | null
  epic: string | null
  phases: { id: string | null; title: string | null; count: number }[]
}

// One issue that closes several tasks together (a batch issue).
export interface GraphBatch {
  id: string
  repository: string
  number: number
  url: string | null
  lead: string
  members: string[]
}

export interface Graph {
  revision: number
  // Batch issues with their member task IDs; older backends omit it.
  batches?: GraphBatch[]
  // Epics across plans, each with its member plan IDs in order.
  epics: { id: string; title: string; count: number; plans?: string[] }[]
  // The plans the Graph drills into, with their phases; older backends omit it.
  plans?: GraphPlan[]
  // The groups this level draws, in order (groupGraph); not from the backend.
  groups?: { id: string | null; title: string }[]
  statuses: { id: string; label: string; complete: boolean }[]
  repositories: string[]
  total: number
  tasks: GraphTask[]
  edges: GraphEdge[]
  // Tasks of specs not approved yet, kept apart so no other view counts
  // them; the Graph draws them with withDrafts. Older backends omit it.
  drafts?: { specs: { name: string; title: string; status: string; count: number }[]; total: number; tasks: GraphTask[]; edges: GraphEdge[] }
}

// The Graph with its draft tasks folded in, or as it is with `show` off.
// Display only: a draft is never ready (its state is 'draft').
export function withDrafts(graph: Graph, show: boolean): Graph {
  const drafts = graph.drafts
  if (!show || !drafts?.tasks.length) return graph
  return { ...graph, total: graph.total + drafts.tasks.length, tasks: [...graph.tasks, ...drafts.tasks], edges: [...graph.edges, ...drafts.edges] }
}

interface GraphFilter {
  epic?: string
  phase?: string
  repository?: string
  status?: string
  // One plan's tasks: its stored plan ID, its spec folder, or both.
  plan?: string
  spec?: string
}

// What a notice's link found (direct-links D3): its item is open (and
// marked `linked`), closed, or unknown here.
interface DecisionTarget {
  state: 'open' | 'closed' | 'unknown'
  taskId?: string | null
  newer?: boolean
}

// A worker chat on another machine's crew, from a runner over SSH (R84).
export interface RemoteWorker {
  host: string
  crewId: string
  taskId: string
  state: string
  chatKey: string
  status: string | null
  updatedAt: string
  // The runner crew's dashboard chat URL, built from this machine's own
  // settings. Null when no dashboard URL is set for the host. No token.
  attachUrl: string | null
  // The last read of the runner failed; this is its last answer.
  stale: boolean
  lastOkAt: string | null
}

// Where one attempt opens (direct-links D2): a chat, its log, a crew to
// connect, or nothing, with the label and the machine it runs on.
export interface AttemptDestination {
  action: 'chat' | 'log' | 'connect' | 'none'
  label: string | null
  href: string | null
  machine: string
  note?: string | null
}

export interface DeliverySession {
  slot: string
  role: string
  attempt: number
  title: string | null
  status: string | null
  statusAt: string | null
  boundAt: string | null
  model?: string | null
  // What Kiro Crew said the session ran on; null when it does not report it.
  served?: { model: string | null; withheld: boolean; changed: boolean } | null
  commit?: string | null
  link?: string | null
  // The crew, agent, and why (R41.9, R53.10).
  agent?: string | null
  crew?: string
  crewUnreachable?: boolean
  sessionReason?: string | null
  // `kirocrew` (a chat) or `process` (an agent CLI under the supervisor).
  executor?: string
  // A live `process` session's details from the supervisor (R98.1).
  process?: ProcessDetails
  // Where this exact attempt opens (direct-links D2); older backends omit it.
  open?: AttemptDestination
  // The worker's state (stalled-workers §D3); null once the attempt ended.
  workerState?: WorkerState | null
}

export interface ProcessDetails {
  harness: string
  // The supervisor's record: requested, running, exited, gone or stopped.
  state: string
  exitCode: number | null
  run: number
  logTail: string | null
  // USD, when the harness definition says where to read it.
  cost: number | null
  // What a person runs to join the session; copied, never run here.
  attach: string | null
}

// One role's verdict on one subject commit (design §5.2).
export interface RoundVerdict {
  role: string
  attempt: number
  outcome: string
  verdict: string | null
  model: string | null
  served?: string | null
  commit: string | null
  stale: boolean
  cause: string | null
  slot: string | null
  link: string | null
  findings: { ref: string; kind: string; paths: string[]; text: string; state: string }[]
}

export interface ReviewRound {
  commit: string | null
  current: boolean
  verdicts: RoundVerdict[]
}

// One task's link set from src/app/tasks/scm-links.ts (R92.1-R92.3). URLs are
// built by the backend from validated fields; the page still passes each
// through safeHref.
export interface TaskLinks {
  branch: { ref: string; url: string } | null
  pr: { number: number; url: string; state: 'open' | 'closed' | 'merged' | 'unknown' } | null
  // `dot` is the state only when `head` is the task's current commit;
  // otherwise it is 'stale' (R92.3).
  checks: { state: 'pass' | 'fail' | 'pending'; dot: 'pass' | 'fail' | 'pending' | 'stale'; head: string; ageMs: number | null; current: boolean; url: string | null } | null
}

// A serial run's members and how many the worker reported done.
export interface RunProgress {
  members: { id: string; done: boolean }[]
  done: number
}

export interface DeliveryItem extends TaskOwner {
  id: string
  title: string
  // Its plan, epic and phase (R59.10); older backends omit them.
  planId?: string | null
  epic?: string | null
  phase?: { id: string; title: string } | null
  // A sub-issue link the cap or GitHub left out (R59.9, R59.15).
  subIssue?: { parent: string; reason: string } | null
  status: string | null
  complete: boolean
  repository: string | null
  sessions: DeliverySession[]
  // A worker start queued and not bound yet (direct-links DL1.3).
  starting?: boolean
  // The serial run this task starts: its members in order, each done or not
  // (workflow rule 23); null for a task that starts no run.
  run?: RunProgress | null
  evidence: {
    id?: string
    kind?: string | null
    commit?: string | null
    text: string | null
    exitCode?: number | null
    at?: string | null
  }[]
  integration: { commit: string | null; branch: string | null; at: string | null } | null
  pullRequests: { number: number | null; url: string | null; merged: boolean }[]
  deliveries: Record<string, unknown>[]
  // A quota limit with no live session (stalled-workers §D10).
  quota?: WorkerState | null
  rounds?: ReviewRound[]
  worktrees: Record<string, unknown>[]
  // A timed wait with no live session (stalled-workers §D10): In flight
  // shows it as one row with Wake now.
  waiting?: WorkerState | null
  // Branch, pull request, checks and landed commit from stored records
  // (R92.1-R92.3); older backends omit it.
  links?: TaskLinks | null
  // What a person must do before the task moves (a manual step).
  needsYou?: unknown
  handSetReview?: boolean
  noSession?: 'review' | 'running' | null
  nextAction?: string | null
  planArchived?: string | null
}

// What Needs you shows so a person can decide in place (needs-you-context.mjs).
export interface TaskText {
  summary: string | null
  acceptance: string[]
}
export interface ItemContext {
  task?: { id: string; title: string }
  // planId is null when no stored plan exists; the name is then plain text.
  spec?: { planId: string | null; name: string | null; title: string } | null
  source?: { path: string; lineStart: number | null; lineEnd: number | null } | null
  text?: TaskText
  prior?: ({ title: string | null } & TaskText) | null
  unblocks?: { total: number; tasks: { id: string; title: string }[] }
  links?: TaskLinks | null
  // The checks the task stopped on, each with its first error line when the
  // check gave one.
  failedChecks?: { commit: string | null; checks: { name: string; conclusion: string | null; firstError: string | null }[] } | null
  // Task-scoped sections from the exact approved spec revision.
  referenceMaterial?: {
    kind: 'requirement' | 'design'
    ref: string
    path: string
    lineStart: number
    lineEnd: number
    text: string
  }[]
}

// One task in a review group.
export interface ReviewTask extends TaskOwner {
  id: string
  title: string
  status: string | null
  context?: ItemContext
}

// A Needs you row's own action (plugin-credentials §D7, §D10): Use this
// one. `confirm` lists the high-risk
// steps the shared confirm shows before the operation runs.
export interface NeedsYouAction {
  label: string
  operation: 'plugin.credentials.pick' | 'claim.delete' | 'lane.resume'
  input: Record<string, unknown>
  confirm?: HighRiskStep[]
}

export interface ConflictItem extends TaskOwner {
  context?: ItemContext
  actions?: NeedsYouAction[]
  // The item a notice's link opened (direct-links D3).
  linked?: boolean
  kind: 'decision' | 'needs-human' | 'review' | 'stale-session' | string
  // Null for a review group, which stands for many tasks.
  taskId: string | null
  title: string
  detail: string
  // A crew-mode item: the .avoozl.json hash Let the tick run it saves against.
  hash?: string
  field?: string
  slot?: string
  // A feedback-scope item: the feedback item its dismiss names.
  feedback?: string
  link?: string | null
  // When the item opened, for the age filter; older backends omit it.
  openedAt?: string | null
  // A held pull request that waited past delivery.runGateRemindMinutes.
  overdue?: boolean
  // A needs-human item: why it waits on a person. 'hand-set-review':
  // status running or review with no live session behind it. 'disk': a
  // volume too full for a worktree. 'crew-mode': a workspace a Crew Mode
  // conductor drove, held until a person lets the tick run it (WP1.3).
  // 'draft-pr': a draft pull request Avoozl opened, waiting for a person
  // to release it; 'pr-merge': one whose checks passed, waiting for a
  // person to merge it (R119). 'autopilot-off': ready tasks wait because
  // this machine has no loop.
  reason?:
    | 'review'
    | 'autopilot-off'
    | 'blocked'
    | 'crew-mode'
    | 'delivery-decision'
    // A quota limit whose fallback is refused: fixed in Settings › Models.
    | 'fallback-refused'
    | 'hand-set-review'
    | 'manual-ready'
    | 'approval'
    | 'disk'
    | 'phase-check'
    | 'required-check'
    | 'plugin-check-clash'
    | 'draft-pr'
    | 'pr-merge'
    | 'stale-claim'
    | 'pr-closed'
    // A worker's scope answer to review feedback (pf-4.1): dismissed here.
    | 'feedback-scope'
    // Answered on their own page: a manual step, a stopped line, a plugin to approve.
    | 'manual-ready'
    | 'line-stopped'
    | 'plugin-approval'
  // A failed phase plugin check (plugin-checks D7): the proposed fix, whose
  // text holds the check's output as untrusted data, and the run it is for.
  phaseFix?: { run: string; plan: string; phase: string; repository: string; text: string }
  // A draft-pr or pr-merge item (R119): its landing queue, by repository ID and base,
  // and its key there; `repository` and `pullRequest` name it on GitHub.
  repositoryId?: string
  base?: string
  key?: string
  // A branch-landing item (RC16.6): the branch and the head a person may approve.
  repository?: string
  branch?: string
  head?: string
  // A stale-session item: its delivery's state; Retry applies to 'decision'.
  deliveryState?: string | null
  // A content-match or content-unavailable item (design §4.9): the decision
  // id, the rule set, its rules and where they matched. Never the text.
  id?: string
  set?: string
  rules?: string[]
  boundary?: string
  target?: string | null
  line?: number | null
  readable?: boolean
  // A review group: the plan it is for and its tasks.
  plan?: string
  tasks?: ReviewTask[]
  // The archived plan the item's task belongs to, or null.
  planArchived?: string | null
  // A draft-pr or pr-merge item (R119): its pull request and head.
  pullRequest?: number
  commit?: string
}

// A `report` content rule finding: the content was written.
export interface ContentReport {
  id: string
  set: string
  rule: string
  boundary: string
  target: string
  line: number | null
  taskId: string | null
  version: string | null
  at: string | null
}

export type EpicNext =
  | { kind: 'action'; text: string }
  | { kind: 'wait'; text: string; event: string; recheckAt: string }
  | { kind: 'decision'; text: string; owner: string; link?: string }

// One epic (epic.get, Requirement 59.10): its goal, what done means, and
// each member plan with computed progress. Writes nothing.
export interface EpicView {
  id: string
  title: string
  approved: boolean
  goal: string | null
  done: string | null
  progress: { done: number; total: number }
  // The tick's one line for this epic: what it did, what it awaits, or who must decide.
  next: EpicNext | null
  complete: boolean
  members: {
    plan: string
    title: string
    confirmed: boolean
    status: string
    progress: { done: number; total: number }
    phases: { id: string | null; title: string | null; done: number; total: number }[]
  }[]
  decisions: { taskId: string; title: string; decision: string; plan: string }[]
}

interface IntegrationBranch {
  key: string
  repository: string
  branch: string
  head: string | null
  base: string | null
  behind: number | null
  checks: 'green' | 'red' | 'pending' | null
  tasksMerged: number
  tasksTotal: number
  accepted: boolean
  landing: { head: string; approvedBy: string; at: string } | null
  error: string | null
  readAt: number | null
}

// One line per branch: tasks merged, distance behind the default branch, and the head's checks.
export function branchLine(row: IntegrationBranch): string {
  const behind = row.behind === null ? 'distance unknown' : row.behind === 0 ? `level with ${row.base}` : `${row.behind} behind ${row.base}`
  const checks = row.checks ? `head checks ${row.checks}` : 'head not read yet'
  return `${row.tasksMerged} of ${row.tasksTotal} tasks merged · ${behind} · ${checks}${row.accepted ? ' · accepted' : ''}`
}

// One claim branch (claims.view): its task, who holds it,
// its head commit and age, and whether it is stale.
export interface ClaimRow {
  repository: string
  branch: string
  spec: string
  task: string
  title: string | null
  holder: string
  head: string | null
  at: string | null
  ageHours: number | null
  stale: boolean
}

// One lane on this machine (lanes.view). `open` is the
// command or chat that opens its session.
export interface LaneRow {
  lane: string
  role: string
  header: string
  harness: string | null
  state: string
  task: string | null
  slot: string | null
  open: string | null
}

export function viewsClient(api: AppApi) {
  const run = async <T>(operation: string, input: Record<string, unknown>, workspaceId: string, expectedRevision?: number) => {
    const reply = await api.post<{ result: T }>(COMMAND_PATH, {
      operation,
      input,
      workspaceId,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    })
    return reply.result
  }
  return {
    // Send message on a `process` session (R98.2): queued for the supervisor.
    sendSession: (workspaceId: string, slot: string, text: string) =>
      run<{ id: string; state: 'queued'; slot: string; taskId: string }>('session.send', { slot, text }, workspaceId),
    // Integration branches (RC16.8) and the person-only landing approval (RC16.6).
    branches: (workspaceId: string) => run<{ branches: IntegrationBranch[] }>('integration.view', {}, workspaceId),
    land: (workspaceId: string, repository: string, branch: string, head: string) => run<unknown>('integration.land', { repository, branch, head }, workspaceId),
    claims: (workspaceId: string) => run<{ claims: ClaimRow[] }>('claims.view', {}, workspaceId).then((r) => r.claims),
    lanes: (workspaceId: string) => run<{ lanes: LaneRow[] }>('lanes.view', {}, workspaceId).then((r) => r.lanes),
    graph: (workspaceId: string, filter: GraphFilter = {}) => {
      const input: Record<string, unknown> = {}
      for (const key of ['epic', 'phase', 'repository', 'status', 'plan', 'spec'] as const) if (filter[key]) input[key] = filter[key]
      return run<Graph>('graph.view', input, workspaceId)
    },
    landing: (workspaceId: string) => run<LandingView>('landing.view', {}, workspaceId),
    epic: (workspaceId: string, id: string) => run<EpicView>('epic.get', { id }, workspaceId),
    delivery: (workspaceId: string) => run<{ revision: number; items: DeliveryItem[] }>('delivery.view', {}, workspaceId).then((r) => r.items),
    deliveryPage: (workspaceId: string) =>
      run<{ revision: number; items: DeliveryItem[]; contentReports?: ContentReport[]; laneLimit?: number | null }>('delivery.view', {}, workspaceId),
    // Replace a local task with a new one; dependents then wait on the new one.
    conflicts: (workspaceId: string) => run<{ revision: number; items: ConflictItem[] }>('conflicts.view', {}, workspaceId).then((r) => r.items),
    conflictsPage: (workspaceId: string, decision?: string | null) =>
      run<{ revision: number; items: ConflictItem[]; target?: DecisionTarget }>('conflicts.view', decision ? { decision } : {}, workspaceId),
    // Local tasks only: the backend refuses edits to a github task's row.
    updateTask: (workspaceId: string, id: string, change: Record<string, unknown>, expectedRevision: number) =>
      run<unknown>('task.update', { id, ...change }, workspaceId, expectedRevision),
    // Let the tick run a workspace a Crew Mode conductor drove (WP1.3).
    letTickRun: (workspaceId: string, expectedHash?: string) => run<unknown>('delivery.runner.release', expectedHash ? { expectedHash } : {}, workspaceId),
    // A Needs you action; its high-risk steps are allowed first, by the
    // person who pressed Allow in the confirm.
    needsYouAction: async (workspaceId: string, action: NeedsYouAction) => {
      const steps = action.confirm ?? [],
        allow = steps.length ? (await run<{ grants: string[] }>('github.job.confirm', { steps }, workspaceId)).grants : []
      return run<unknown>(action.operation, { ...action.input, ...(steps.length ? { allow } : {}) }, workspaceId)
    },
    // Approve on a draft pull request Avoozl opened: mark it ready for review (R119.3).
    releaseDraft: (workspaceId: string, at: { repositoryId: string; base: string; key: string }) => run<{ pr: number; released: boolean }>('landing.ready', at, workspaceId),
    // Merge a released pull request at the exact head whose checks passed (R119.3).
    mergePull: (workspaceId: string, at: { repositoryId: string; base: string; key: string; commit: string }) =>
      run<{ pr: number; commit: string }>('landing.merge', at, workspaceId),
    // Retry a delivery waiting on a decision, dismissing the named findings.
    retry: (workspaceId: string, taskId: string, dismiss: { finding: string; reason: string }[] = []) => run<unknown>('delivery.retry', { taskId, dismiss }, workspaceId),
    // Wake now (stalled-workers SW6.7): a person's; the next tick wakes it.
    wake: (workspaceId: string, taskId: string) => run<{ taskId: string; wokenAt: string }>('delivery.wake', { taskId }, workspaceId),
    // Stop and fall back (stalled-workers SW7.7): a person's; the quota step
    // opens the fallback once a later status read confirms the stop.
    fallBack: (workspaceId: string, taskId: string) => run<unknown>('delivery.fallBack', { taskId }, workspaceId),
    // Content rules (design §4.9): read the matched line again from its
    // source (never stored), and allow one blocked write once, with a reason.
    showContentLine: (workspaceId: string, id: string) => run<{ id: string; line: number | null; text: string | null; reason?: string }>('content.show', { id }, workspaceId),
    allowContentOnce: (workspaceId: string, id: string, reason: string) => run<unknown>('content.allow', { id, reason }, workspaceId),
  }
}

export function graphSummary(graph: Graph) {
  return {
    tasks: graph.tasks.length,
    edges: graph.edges.length,
    blocking: graph.edges.filter((e) => e.blocking).length,
    ready: graph.tasks.filter((t) => t.ready).length,
  }
}

// Only http(s) links are clickable. Evidence and PR text comes from agents and
// GitHub, so anything else (javascript:, file:, data:) renders as plain text.
// One portion in a landing queue, or one that landed (landing.view). Read
// from Avoozl's own store; `url` is the pull request's GitHub page.
interface LandingRow {
  key: string
  base: string
  repository: string | null
  tasks: { id: string; title: string }[]
  pr: number | null
  url: string | null
}
interface LandingView {
  queue: (LandingRow & { position: number; queuedAt: string | null; held: string })[]
  landed: (LandingRow & { at: string })[]
  landedThisWeek: number
}

export function safeHref(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

// Kiro Crew's own pages and chats: the only relative links the app makes.
// A Remote Crew chat is `/chat?crew=…&crewSid=…` (direct-links D2), and the
// desktop app's registered link opens a local chat.
const APP_PATH = /^\/(?:chat\?(?:sid|crew)=|apps\/|settings\/instances$)[^\s\\]*$/
const DESKTOP = /^kirocrew:\/\/chat\?sid=[A-Za-z0-9._:%-]+$/

// Every href in the UI: an http(s) URL (safeHref) or one of Kiro Crew's own
// pages. Anything else is undefined, so the anchor renders as plain text.
export function linkHref(value: unknown): string | undefined {
  if (typeof value === 'string' && (APP_PATH.test(value) || DESKTOP.test(value))) return value
  return safeHref(value) ?? undefined
}

export function sessionLabel(session: DeliverySession): string {
  return [
    `${session.role} #${session.attempt}`,
    session.crewUnreachable ? 'crew unreachable' : (session.status ?? 'not observed'),
    session.crew && session.crew !== 'local' ? `on ${session.crew}` : null,
    session.agent && session.agent !== 'kirocrew-worker' ? session.agent : null,
    modelLabel(session),
  ]
    .filter(Boolean)
    .join(' · ')
}

// Requested vs served model (§5.2). A Kiro Crew that reports no served model
// gets "served model not reported", and its requested model is trusted.
export function modelLabel(session: DeliverySession): string | null {
  if (session.served === undefined) return session.model ?? null
  const requested = `requested ${session.model ?? 'agent default'}`
  if (!session.served) return `${requested}, served model not reported`
  const flags = [session.served.withheld ? 'withheld' : null, session.served.changed ? 'changed mid-session' : null].filter(Boolean).join(', ')
  return `${requested}, served ${session.served.model ?? 'unknown'}${flags ? ` (${flags})` : ''}`
}

// A verdict's one-line label: role, verdict (or why it has none), model, and
// whether a newer commit made it stale.
export function verdictLabel(verdict: RoundVerdict): string {
  const said = verdict.outcome === 'refused' ? `${verdict.verdict ?? 'verdict'} refused` : (verdict.verdict ?? (verdict.outcome === 'failed' ? 'no verdict' : verdict.outcome))
  const model = verdict.served && verdict.served !== verdict.model ? `${verdict.model ?? 'model unknown'} → served ${verdict.served}` : (verdict.model ?? 'model unknown')
  return [verdict.role, said, model, verdict.stale ? 'stale' : null].filter(Boolean).join(' · ')
}

// Scalar fields of a record another task stores (deliveries, worktrees), for
// display without guessing its shape.
export function scalarFields(record: Record<string, unknown>): [string, string][] {
  return Object.entries(record)
    .filter(([key, value]) => key !== 'taskId' && ['string', 'number', 'boolean'].includes(typeof value))
    .map(([key, value]) => [key, String(value)])
}

export const CONFLICT_LABELS: Record<string, string> = {
  decision: 'Open decision',
  'needs-human': 'Needs you',
  review: 'Review',
  'stale-session': 'Session ended',
  untick: 'Tick removed',
  'content-match': 'Content rule',
  'content-unavailable': 'Rule set unavailable',
  'provider-out': 'Provider out',
  'tick-failed': 'Tick failed',
  'branch-landing': 'Ready to land',
}

// One review chat or verdict on a task, for the drawer, the Delivery card
// and the In flight card: who reviews, the model asked for and the one
// served, the round, the verdict, and the chat to attach to.
interface ReviewRun {
  key: string
  role: string
  round: number
  requested: string | null
  served: string | null
  status: string | null
  verdict: string | null
  stale: boolean
  link: string | null
  live: boolean
}

const ENDED_SESSION = new Set(['closed', 'lost', 'gone'])

// Every non-worker session and every review verdict on a delivery item,
// newest round first. A verdict and the session that gave it are one run.
export function reviewRuns(item: DeliveryItem | null): ReviewRun[] {
  if (!item) return []
  const runs = new Map<string, ReviewRun>()
  for (const session of item.sessions)
    if (session.role !== 'worker')
      runs.set(`${session.role}:${session.attempt}`, {
        key: session.slot,
        role: session.role,
        round: session.attempt,
        requested: session.model ?? null,
        served: session.served?.model ?? null,
        status: session.status,
        verdict: null,
        stale: false,
        link: session.link ?? null,
        live: !ENDED_SESSION.has(session.status ?? ''),
      })
  for (const round of item.rounds ?? [])
    for (const verdict of round.verdicts) {
      if (verdict.role === 'checks') continue
      const key = `${verdict.role}:${verdict.attempt}`
      const known = runs.get(key)
      runs.set(key, {
        key: known?.key ?? `${key}:${verdict.commit ?? ''}`,
        role: verdict.role,
        round: verdict.attempt,
        requested: known?.requested ?? verdict.model ?? null,
        served: known?.served ?? verdict.served ?? null,
        status: known?.status ?? null,
        verdict: verdict.verdict ?? verdict.outcome ?? null,
        stale: verdict.stale,
        link: known?.link ?? verdict.link ?? null,
        live: known?.live ?? false,
      })
    }
  return [...runs.values()].sort((a, b) => b.round - a.round || a.role.localeCompare(b.role))
}

// The plain label for a status with no live session behind it (graph.view
// `noSession`): set by hand, or left by a session that ended.
export function noSessionLabel(status: string | null | undefined): string {
  return status === 'running' ? 'Waiting on your decision: marked running, but no session is running' : 'Waiting on your decision: marked in review, but no review is running'
}
