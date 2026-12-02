// Read models for the app page's Graph, Delivery and Conflicts views (§8).
// Each one reads the store and writes nothing, so all three classify as
// `observe`. Old or read-only workspaces may lack newer tables; those read as
// empty rather than failing the view.
import { runView } from "../workers/serial-runs.ts";
import { tickFailedItems } from "../tick/tick-activity.ts";
import { queryTasks, reviewSettled, statusComplete } from "../../model.ts";
import {
  completionReached,
  isManual,
  taskAuthority,
  taskCompletion,
  taskDone,
  taskKind,
  taskRepository,
  taskRoute,
} from "../../work-model.ts";
import { workspaceRepositories } from "../workspace/workspace-repositories.ts";
import { draftGraph } from "../specs/graph-drafts.ts";
import { graphItems, graphOf } from "../specs/graph.ts";
import { specTasks } from "../specs/spec-tasks.ts";
import { FINAL_STATUSES } from "../sessions/session-bindings.ts";
import { stopDismissed } from "../delivery/conflict-actions.ts";
import {
  busyTaskIds,
  DELIVERY_DEFAULTS,
  decisionText,
  deliveryFindings,
  dispatchOrder,
  liveAttempt,
  startNowIds,
} from "../delivery/delivery.ts";
import type { Closure, Delivery, Finding } from "../delivery/delivery.ts";
import { workerState } from "../delivery/worker-state.ts";
import {
  quotaState,
  sessionState,
  type StateContext,
} from "../delivery/worker-facts.ts";
import { workerStateText } from "../delivery/worker-state-text.ts";
import { sessionUrl } from "../tick/notifications.ts";
import { processSessionDetails } from "../executors/process-view.ts";
import { attemptDestination } from "./direct-links.ts";
import { machineAvoozlPaths } from "../settings/host-config.ts";
import { taskSourceRefs } from "../../task-identity.ts";
import { taskFlow } from "../flow/flow.ts";
import { NODE_STATES } from "../../delivery-lanes.ts";
import { crossPlanEpics, epicOfPlan, taskEpic } from "../epics/epics.ts";
import { fail } from "../store/store.ts";
import { linkSets } from "../tasks/scm-links.ts";
import { epicRows } from "../epics/epic-rows.ts";
import { epicNextOf } from "../epics/epic-controller.ts";
import { taskLinks } from "../tasks/scm-links.ts";
import { feedbackShown } from "../delivery/feedback-routing.ts";
import { earlyReviewShown } from "../landing/early-review.ts";
import type { Store } from "../store/store.ts";
import type { Edge, Snapshot, Task } from "../../types.ts";
import type { StoredRecord } from "../store/store.ts";
import type { Plan } from "./operations.ts";
import type { SessionBinding } from "../sessions/session-bindings.ts";
import type { SpecFolder } from "../specs/spec-plans.ts";
import { DEFAULT_SPECS_PATH } from "../specs/specs-path.ts";
import {
  checkCommand,
  repositoryChecks,
} from "../workspace/repository-checks.ts";
import { pluginChecksOf } from "../plugins/plugin-checks.ts";
import { taskPluginChecks } from "../plugins/check-stages.ts";
import { contextChip } from "../context/context-record.ts";

const BLOCKING = new Set(["requires", "sequence"]);
// The fields the needs-you checks read from a task.
type StateTask = Pick<
  Task,
  "id" | "title" | "status" | "decision" | "planArchived"
>;
const DELIVERY_STATUSES = new Set(["running", "review", "failed"]);
type ExecutionState =
  | "waiting"
  | "running"
  | "needs-you"
  | "done"
  | "failed"
  | "skipped";
type ExecutionStage = {
  id: "worker" | "checks" | "review" | "land";
  label: string;
  state: ExecutionState;
};

// Rows of a table this workspace may not have yet: a database that predates
// it, or a table another task adds later.
// A turns or second-vanish decision names its checkpoint (stalled-workers
// §D9.4, §D10).
function checkpointDetail(delivery: DeliveryRow) {
  const text = decisionText(delivery as Delivery, Date.now());
  return text ? `${text.cause} ${text.next}` : null;
}

function optionalList<T = StoredRecord>(store: Store, table: string): T[] {
  try {
    return store.list<T>(table);
  } catch {
    return [];
  }
}

function optionalGet<T = StoredRecord>(
  store: Store,
  table: string,
  id: string,
): T | null {
  try {
    return store.get<T>(table, id);
  } catch {
    return null;
  }
}

const successfulVerification = (entry: {
  outcome?: string;
  verdict?: string;
}) =>
  entry.outcome === "accepted" ||
  entry.verdict === "approved" ||
  entry.outcome === "approved";
const failedVerification = (entry: { outcome?: string; verdict?: string }) =>
  ["failed", "rejected", "refused"].includes(entry.outcome ?? "") ||
  entry.verdict === "changes-requested";

// The stages Avoozl runs for one task. These are execution stages, not graph
// dependencies: task list order still supplies every edge in the graph.
function taskExecution(
  task: Task,
  complete: boolean,
  delivery: DeliveryRow | null,
  bindings: SessionBinding[],
): ExecutionStage[] {
  const state = delivery?.state ?? "",
    commit = delivery?.commit,
    current = (delivery?.verifications ?? []).filter(
      (entry) => !commit || !entry.commit || entry.commit === commit,
    ),
    checks = current.filter((entry) => !entry.role),
    reviews = current.filter((entry) => Boolean(entry.role)),
    liveWorker = bindings.some(
      (binding) =>
        binding.taskId === task.id &&
        binding.role === "worker" &&
        !FINAL_STATUSES.has(binding.status ?? ""),
    ),
    liveReview = bindings.some(
      (binding) =>
        binding.taskId === task.id &&
        String(binding.role).startsWith("review:") &&
        !FINAL_STATUSES.has(binding.status ?? ""),
    ),
    // A task woken from a wait (stalled-workers §D9.3) sits `failed` for the
    // planner until its next attempt opens; it is waiting, not failed. So
    // does a task the quota step handed to the planner (§D8).
    attempts = delivery?.attempts as { outcome?: string }[] | undefined,
    reopens =
      state === "failed" &&
      ((Boolean(delivery?.woken) && attempts?.at(-1)?.outcome === "waiting") ||
        attempts?.at(-1)?.outcome === "quota");
  const worker: ExecutionState =
      complete || state === "integrated" || Boolean(commit)
        ? "done"
        : state === "decision" && delivery?.decisionStage === "timebox"
          ? "needs-you"
          : !reopens && (state === "failed" || state === "decision")
            ? "failed"
            : liveWorker || state === "running"
              ? "running"
              : "waiting",
    checksState: ExecutionState = checks.some(failedVerification)
      ? "failed"
      : checks.some(successfulVerification)
        ? "done"
        : ["verified", "integrated"].includes(state)
          ? "skipped"
          : "waiting",
    reviewState: ExecutionState = reviews.some(failedVerification)
      ? "failed"
      : reviews.some(successfulVerification)
        ? "done"
        : liveReview
          ? "running"
          : ["verified", "integrated"].includes(state)
            ? "skipped"
            : "waiting",
    land: ExecutionState =
      complete || state === "integrated"
        ? "done"
        : state === "verified"
          ? "running"
          : state === "decision" && delivery?.decisionStage === "integration"
            ? "failed"
            : "waiting";
  return [
    { id: "worker", label: "Worker", state: worker },
    { id: "checks", label: "Checks", state: checksState },
    { id: "review", label: "Review", state: reviewState },
    { id: "land", label: "Land", state: land },
  ];
}

function claimedLeaves(store: Store): Set<string> {
  try {
    return busyTaskIds(store);
  } catch {
    return new Set<string>();
  }
}

function list(value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  const items = (Array.isArray(value) ? value : [value]).map(String);
  return items.length ? new Set(items) : null;
}

function issueLink(task: Task) {
  const github = task.github;
  if (!github || !(github.number || github.nodeId)) return null;
  return {
    number: github.number ?? null,
    url: typeof github.url === "string" ? github.url : null,
    repository: github.repository ?? null,
  };
}

// Who owns a task, for every view (R28.5): a github task carries its issue
// link; a local task has none and shows "local".
export function ownership(task: Task | null | undefined) {
  if (!task) return {};
  return {
    authority: taskAuthority(task),
    issue: issueLink(task),
  };
}

// What a person must do for a task before it moves, with a link.
// Manual leaves whose blockers hold: each waits in Needs you for a person
// (R61.11). The same readiness rule as `ready`, asked with `manual`.
function manualWaitingIds(data: Snapshot, repositories: string[]) {
  return new Set(
    queryTasks(data, {
      scope: "all",
      repositories,
      manual: true,
      q: "ready:true",
    })
      .filter(isManual)
      .map((task) => task.id),
  );
}

function needsYou(task: StateTask, manual: Set<string> | null = null) {
  if (manual?.has(task.id))
    return {
      reason: `Waiting for a person: ${task.title ?? task.id}`,
      link: null,
      manual: true,
    };
  return null;
}

// A task waits for review: flagged, and not done, recorded or archived.
function needsTextReview(data: Snapshot, task: Task) {
  return Boolean(task.needsReview) && !reviewSettled(data, task);
}

// Tasks with a live Avoozl session (worker, checks, reviewer, planner):
// bound, not closed, lost, gone or dismissed, and not past its done or
// blocked report. A Kiro Crew chat that reported done stays open and its
// last read status stays "working" (P39 live), so the report ends it here.
// The Graph's Running state and the Dashboard's In flight list both read
// this, so they always agree.
function liveSessions(store: Store) {
  const ids = new Set<string>();
  for (const row of optionalList<SessionBinding>(store, "session_bindings"))
    if (
      typeof row?.taskId === "string" &&
      liveAttempt(row) &&
      row.status !== "gone" &&
      !row.dismissedAt
    )
      ids.add(row.taskId);
  return ids;
}

// Status `review` or `running` with no live session and no delivery under
// way: set by hand (an old import, an edit) or left behind by a session
// that ended, so nothing runs and there is nothing to attach to. The
// runner already counts status review as needing a person; the views say
// so plainly instead of drawing it as in progress. Returns the status, or
// null.
function statusWithoutSession(
  task: StateTask,
  live: Set<string>,
  claimed: Set<string>,
) {
  return ["review", "running"].includes(task.status) &&
    !live.has(task.id) &&
    !claimed.has(task.id)
    ? task.status
    : null;
}

// A task in a timed wait with no live session (stalled-workers §D10): its
// worker state, which In flight shows as one row with Wake now. The wait
// state reads no setting, so the defaults stand in for the limits.
function waitingState(rows: DeliveryRow[] | undefined, live: boolean) {
  const wait = rows?.find((row) => row.state === "waiting")?.wait as
    | Delivery["wait"]
    | undefined;
  return wait && !live
    ? workerState({ wait, hold: wait.hold }, DELIVERY_DEFAULTS, Date.now())
    : null;
}

// The plain reason for a status with no session behind it.
const noSessionLine = (status: string) =>
  status === "running"
    ? "Marked running, but no session is running"
    : "Marked in review, but no review is running";

// The archived plans, and the one a task belongs to (or null). Views mark
// archived work with it; the page hides it unless Show archived is on.
function archivedPlanOf(store: Store): (task: Task) => string | true | null {
  const archived = optionalList<Plan>(store, "plans").filter(
    (plan) => plan.archivedAt && !plan.deletedAt,
  );
  if (!archived.length) return () => null;
  return (task) =>
    task.planArchived ||
    archived.find((plan) =>
      inPlan(task, { plan: plan.id, spec: plan.spec || null }),
    )?.id ||
    null;
}

// Tasks waiting for review, one item per plan, spec folder or document, so
// a plan move that touches 70 tasks is one thing to look at, not 70.
function reviewGroups(store: Store, data: Snapshot) {
  const plans = new Map(
      optionalList<Plan>(store, "plans").map((plan) => [plan.id, plan]),
    ),
    groups = new Map<
      string,
      { key: string; name: string; tasks: Record<string, unknown>[] }
    >();
  for (const task of data.tasks) {
    if (!needsTextReview(data, task)) continue;
    const spec = specOf(task),
      document = taskSourceRefs(task)[0]?.document ?? null,
      [key, name] = task.planId
        ? [`plan:${task.planId}`, plans.get(task.planId)?.title || task.planId]
        : spec
          ? [`spec:${spec}`, spec]
          : document
            ? [`doc:${document}`, document]
            : ["none", "no plan"];
    const group = groups.get(key) ?? { key, name, tasks: [] };
    groups.set(key, group);
    group.tasks.push({
      id: task.id,
      title: task.title ?? task.id,
      status: task.status ?? null,
      ...ownership(task),
    });
  }
  return [...groups.values()]
    .sort(
      (a, b) => b.tasks.length - a.tasks.length || a.name.localeCompare(b.name),
    )
    .map((group) => ({
      kind: "review",
      id: `review:${group.key}`,
      taskId: null,
      plan: group.name,
      title: `${group.tasks.length} ${group.tasks.length === 1 ? "task" : "tasks"} in ${group.name} changed: check ${group.tasks.length === 1 ? "it" : "them"}`,
      detail:
        "Each is new, or its own text in the plan changed since it was last reviewed. None starts until you mark it reviewed.",
      tasks: group.tasks,
    }));
}

// What a task's Graph state is judged from, read once, and the rule itself.
function graphStates(store: Store, data: Snapshot) {
  const registered = workspaceRepositories(store).map((entry) => entry.id),
    claimed = claimedLeaves(store),
    ready = new Set(
      queryTasks(data, {
        scope: "all",
        repositories: registered,
        claimed,
        q: "ready:true",
      }).map((task) => task.id),
    ),
    complete = (status: string | undefined) => statusComplete(data, status),
    archivedTaskIds = new Set(
      data.tasks.filter((task) => task.archivedAt).map((task) => task.id),
    ),
    live = liveSessions(store),
    manual = manualWaitingIds(data, registered),
    deliveryDecisions = new Set(
      optionalList<DeliveryRow>(store, "task_deliveries")
        .filter((delivery) => delivery.state === "decision")
        .map((delivery) => delivery.taskId)
        .filter((id) => !archivedTaskIds.has(id)),
    );
  // One state per node for the Graph drawing. Needs-you comes first among
  // open tasks so a person sees it even on a running or deferred task.
  const state = (task: Task) => {
    if (complete(task.status)) return "done";
    if (task.archivedAt) return "deferred";
    if (
      task.decision ||
      deliveryDecisions.has(task.id) ||
      task.status === "blocked" ||
      statusWithoutSession(task, live, claimed) ||
      needsYou(task, manual)
    )
      return "needs-you";
    if (task.status === "deferred" || task.planArchived) return "deferred";
    // Running only while a session is live; a delivery between sessions
    // (the tick opens the next one) waits.
    if (live.has(task.id)) return "running";
    // Done as `next` counts it once nothing else holds it: the task's
    // completion level reached, such as a leaf merged into its base.
    if (taskDone(task, complete)) return "done";
    return ready.has(task.id) ? "ready" : "waiting";
  };
  return {
    registered,
    claimed,
    ready,
    complete,
    live,
    manual,
    state,
  };
}

const STATE_LABELS = new Map(NODE_STATES);

// A stored task with the state the Graph draws it in and the page's word for
// it, for `query` and `task.get`. The rule is graph.view's own, so the two
// never disagree. The stored status stays; the state sits beside it.
export function withGraphState(store: Store, data: Snapshot) {
  const { state, complete } = graphStates(store, data);
  return (task: Task & Record<string, unknown>) => {
    const id = state(task),
      word = {
        state: id,
        stateLabel: STATE_LABELS.get(id),
        complete: taskDone(task, complete),
      },
      out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(task)) {
      out[key] = value;
      if (key === "status") Object.assign(out, word);
    }
    return "state" in out ? out : { ...out, ...word };
  };
}

// Tasks and blocking edges, filtered by epic (across plans), phase (inside
// a plan), repository and status. Edges are kept only when both ends are
// shown. `ready` uses the same rule as `queue`. Each task carries its epic,
// plan and phase, read from records, never from a file path (R59.6).
//
// `folders` are the spec folders on disk ([{name, spec}]). Tasks of the ones
// not approved come back apart, in `drafts`, with state "draft": never
// ready, never in `tasks`, so no reader of `tasks` counts or releases them.
export function graphView(
  store: Store,
  data: Snapshot,
  input: Record<string, unknown> = {},
  folders: { name: string; spec: SpecFolder | null }[] = [],
) {
  const epics = list(input.epic),
    phases = list(input.phase),
    repositories = list(input.repository),
    statuses = list(input.status),
    { registered, claimed, ready, complete, live, manual, state } = graphStates(
      store,
      data,
    ),
    byId = new Map(data.tasks.map((task) => [task.id, task])),
    archivedOf = archivedPlanOf(store),
    counts = new Map<string | null | undefined, number>();
  const epicOf = new Map(
    data.tasks.map((task) => [task.id, taskEpic(data, task)]),
  );
  for (const task of data.tasks) {
    const epic = epicOf.get(task.id);
    counts.set(epic, (counts.get(epic) || 0) + 1);
  }
  const scope =
    input.plan || input.spec
      ? { plan: nonEmpty(input.plan), spec: nonEmpty(input.spec) }
      : null;
  // The one graph model: each stored spec's task list, the
  // draft spec folders, then every task no spec lists, such as a labeled
  // issue. The page draws its nodes in its order.
  const draft = draftGraph(data, folders, optionalList<Plan>(store, "plans")),
    drafted = new Set(draft.specs.map((spec) => spec.name)),
    stateOf = (id: string) => {
      const task = byId.get(id);
      return task ? state(task) : "waiting";
    },
    graph = graphOf(
      [
        ...optionalList<Plan>(store, "plans")
          .filter((plan) => plan.spec && !plan.deletedAt && plan.files)
          .map((plan) => ({
            name: plan.spec ?? "",
            text: specTasks(plan.files, plan.flat)?.text ?? "",
          })),
        ...folders
          .filter((folder) => drafted.has(folder.name))
          .map((folder) => ({
            name: folder.name,
            text: specTasks(folder.spec?.files, folder.spec?.flat)?.text ?? "",
            draft: true,
          })),
      ],
      { stateOf },
    ),
    listed = new Set(graphItems(graph).map((item) => item.id)),
    issues = graphOf([], {
      stateOf,
      issues: data.tasks.filter((task) => !listed.has(task.id)),
    }),
    place = new Map(
      graphItems({ ...graph, specs: [...graph.specs, ...issues.specs] }).map(
        (item, i) => [item.id, i],
      ),
    ),
    inOrder = <T extends { id: string }>(tasks: T[]) =>
      tasks
        .filter((task) => place.has(task.id))
        .sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0));
  const shown = inOrder(data.tasks).filter(
    (task) =>
      (!scope || inPlan(task, scope)) &&
      (!epics || epics.has(String(epicOf.get(task.id) ?? NO_EPIC))) &&
      (!phases || phases.has(String(task.phase?.id ?? NO_PHASE))) &&
      (!repositories || repositories.has(String(taskRepository(task)))) &&
      (!statuses || statuses.has(String(task.status))),
  );
  const ids = new Set(shown.map((task) => task.id)),
    // Each task's place in the tick's dispatch order (rank, then graph).
    order = new Map(
      [...data.tasks]
        .sort(dispatchOrder(data, startNowIds(store)))
        .map((task, i) => [task.id, i]),
    ),
    deliveries = new Map(
      optionalList<DeliveryRow>(store, "task_deliveries").map((row) => [
        row.taskId,
        row,
      ]),
    ),
    bindings = optionalList<SessionBinding>(store, "session_bindings");
  // Batch issues: one node, shown with its member tasks.
  const batches = new Map<string, Batch>();
  for (const task of data.tasks) {
    const batch = task.github?.batch;
    if (!task.github || !batch?.members || !task.github.number) continue;
    const id = `${task.github.repository}#${task.github.number}`;
    if (!batches.has(id))
      batches.set(id, {
        id,
        repository: task.github.repository,
        number: task.github.number,
        url: task.github.url ?? null,
        lead: batch.lead,
        members: batch.members,
      });
  }
  const batchOf = new Map(
    [...batches.values()].flatMap((batch) =>
      batch.members.map((id): [string, string] => [id, batch.id]),
    ),
  );
  // Draft spec tasks, through the same filters (a draft has no epic and the
  // status "draft"). An edge from an approved task is judged as above.
  const draftShown = inOrder(draft.tasks).filter(
      (task) =>
        (!scope || [scope.plan, scope.spec].includes(task.spec)) &&
        (!epics || epics.has(NO_EPIC)) &&
        (!phases || phases.has(String(task.phase?.id ?? NO_PHASE))) &&
        (!repositories || repositories.has(String(task.repository))) &&
        (!statuses || statuses.has("draft")),
    ),
    draftIds = new Set(draftShown.map((task) => task.id));
  return {
    revision: data.revision,
    batches: [...batches.values()],
    epics: crossPlanEpics(data).map((epic) => ({
      id: epic.id,
      title: epic.title ?? epic.id,
      count: counts.get(epic.id) || 0,
      plans: [...(epic.plans || [])],
    })),
    plans: graphPlans(store, data),
    statuses: (data.statuses || []).map((status) => ({
      id: status.id,
      label: status.label ?? status.id,
      complete: Boolean(status.complete),
    })),
    repositories: registered,
    total: data.tasks.length,
    tasks: shown.map((task) => ({
      id: task.id,
      title: task.title ?? task.id,
      epic: epicOf.get(task.id) ?? null,
      planId: task.planId ?? null,
      spec: specOf(task),
      phase: task.phase ?? null,
      refs: task.refs ?? [],
      order: order.get(task.id),
      kind: taskKind(task),
      route: taskRoute(),
      completion: taskCompletion(task),
      repository: taskRepository(task),
      status: task.status ?? null,
      complete: taskDone(task, complete),
      batch: batchOf.get(task.id) ?? null,
      ready: ready.has(task.id),
      state: state(task),
      execution: taskExecution(
        task,
        taskDone(task, complete),
        deliveries.get(task.id) ?? null,
        bindings,
      ),
      // Waits for review because its own plan text changed; shown as a
      // badge, and once per plan in Conflicts, not as needs-you.
      review: needsTextReview(data, task),
      decision: task.decision ?? null,
      needsYou: needsYou(task, manual),
      // A step only a person does (R61.9), and how it was marked done.
      manual: isManual(task),
      manualDone: isManual(task) ? (task.manualDone ?? null) : null,
      // Spend against the cap (§4.17), or null with no usage.
      // Status review with no session, run or delivery behind it.
      noSession: statusWithoutSession(task, live, claimed),
      handSetReview: statusWithoutSession(task, live, claimed) !== null,
      nextAction: task.nextAction ?? null,
      // The archived plan this task belongs to; the page hides it by default.
      planArchived: archivedOf(task),
      // The chip: epic context the task's last session got (EC9.1).
      epicContext: contextChip(store, task.id),
      ...ownership(task),
    })),
    edges: data.edges
      .filter((edge) => ids.has(edge.from) && ids.has(edge.to))
      .map((edge) => ({
        from: edge.from,
        to: edge.to,
        kind: edge.kind,
        condition: edge.condition ?? null,
        blocking: BLOCKING.has(edge.kind),
        satisfied: completionReached(
          byId.get(edge.from),
          edge.condition,
          complete,
        ),
      })),
    drafts: {
      specs: draft.specs,
      total: draft.tasks.length,
      tasks: draftShown,
      edges: draft.edges
        .filter(
          (edge) =>
            draftIds.has(edge.to) &&
            (draftIds.has(edge.from) || ids.has(edge.from)),
        )
        .map((edge) =>
          byId.has(edge.from)
            ? {
                ...edge,
                satisfied: completionReached(
                  byId.get(edge.from),
                  typeof edge.condition === "string"
                    ? edge.condition
                    : undefined,
                  complete,
                ),
              }
            : edge,
        ),
    },
  };
}

// The epic page and `epic.get` (Requirement 59.4, 59.10): the epic's goal
// and what done means from its requirements.md, each member plan in the
// epic's order with its status, computed progress and phase counts, and the
// open decisions on member tasks. Progress is computed, never stored. `spec`
// is the epic folder as read from disk, or null; `members` is the folder's
// list when no approved row exists. Writes nothing.
export function epicView(
  store: Store,
  data: Snapshot,
  {
    id,
    spec = null,
    members = null,
  }: { id: string; spec?: SpecFolder | null; members?: string[] | null },
) {
  const row = crossPlanEpics(data).find((epic) => epic.id === id) || null;
  if (!row && !spec?.exists) fail(`No epic ${id}.`, 404);
  const plans = optionalList<Plan>(store, "plans").filter(
      (plan) => !plan.deletedAt,
    ),
    epicPlan = row ? plans.find((plan) => plan.id === row.planId) : null,
    files = spec?.exists ? spec.files : (epicPlan?.files ?? {}),
    prose = withoutFrontMatterText(files["requirements.md"] ?? ""),
    graph = graphView(store, data, {}),
    state = new Map(graph.tasks.map((task) => [task.id, task.state])),
    listed = row ? row.listed : (members ?? []),
    confirmed = new Set(row ? row.plans : []);
  const member = (planId: string) => {
    const plan =
        plans.find((entry) => entry.id === planId) ||
        plans.find((entry) => entry.spec === planId) ||
        null,
      tasks = data.tasks.filter(
        (task) => plan && task.planId === plan.id && taskKind(task) === "leaf",
      ),
      finished = (task: Task) =>
        state.get(task.id) === "done" || Boolean(task.archivedAt),
      phases = new Map<string | null, PhaseCount>();
    for (const task of tasks) {
      const key = task.phase?.id ?? null,
        entry = phases.get(key) ?? {
          id: key,
          title: task.phase?.title ?? null,
          done: 0,
          total: 0,
        };
      entry.total++;
      if (finished(task)) entry.done++;
      phases.set(key, entry);
    }
    const done = tasks.filter(finished).length;
    return {
      plan: plan?.id ?? planId,
      title: plan?.title || planId,
      spec: plan?.spec ?? null,
      // Both sides agree (the epic lists it, its front-matter names it).
      confirmed: confirmed.has(plan?.id ?? planId),
      status: !plan
        ? "not imported"
        : plan.state === "approved" && tasks.length && done === tasks.length
          ? "done"
          : plan.state || "draft",
      progress: { done, total: tasks.length },
      phases: [...phases.values()].sort(
        (a, b) => Number(a.id === null) - Number(b.id === null),
      ),
      decisions: tasks
        .filter((task) => task.decision)
        .map((task) => ({
          taskId: task.id,
          title: task.title ?? task.id,
          decision: task.decision,
        })),
    };
  };
  const list = listed.map(member),
    done = list.reduce((sum, item) => sum + item.progress.done, 0),
    total = list.reduce((sum, item) => sum + item.progress.total, 0);
  return {
    revision: data.revision,
    id,
    title: row?.title || (spec?.exists ? specTitleOf(files, id) : id),
    approved: Boolean(row),
    planId: row?.planId ?? epicPlan?.id ?? null,
    goal: section(prose, null),
    done: section(prose, /\bdone\b/i),
    requirements: files["requirements.md"] ?? null,
    design: files["design.md"] ?? null,
    members: list,
    // Lifecycle rows, derived from member state (R102.12).
    rows: epicRows(store, data, files),
    progress: { done, total },
    // The controller's line for this epic from the last tick.
    next: epicNextOf(store, id)?.next ?? null,
    complete: list.length > 0 && list.every((item) => item.status === "done"),
    decisions: list.flatMap((item) =>
      item.decisions.map((d) => ({ ...d, plan: item.plan })),
    ),
  };
}

const withoutFrontMatterText = (text: string) =>
  text.replace(
    /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*\r?(?:\n|$)/,
    "",
  );
const specTitleOf = (files: Record<string, string>, id: string) =>
  withoutFrontMatterText(files["requirements.md"] ?? "")
    .match(/^# (.+)$/m)?.[1]
    ?.trim() || id;

// The prose under the first heading that matches `pattern`, or, with no
// pattern, the prose between the title and the first other heading.
function section(text: string, pattern: RegExp | null) {
  const lines = text.split("\n"),
    out: string[] = [];
  let inside = pattern === null,
    seenTitle = false;
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      if (pattern === null) {
        if (heading[1].length === 1 && !seenTitle) {
          seenTitle = true;
          continue;
        }
        if (out.some((entry) => entry.trim())) break;
        continue;
      }
      if (inside) break;
      inside = heading[1].length > 1 && Boolean(pattern?.test(heading[2]));
      continue;
    }
    if (inside) out.push(line);
  }
  const value = out.join("\n").trim();
  return value || null;
}

export const NO_EPIC = "(none)";
// A batch issue: one node, with its member tasks.
interface Batch {
  id: string;
  repository?: string;
  number: number;
  url: string | null;
  lead?: string;
  members: string[];
}
// A phase's progress inside an epic member plan.
interface PhaseCount {
  id: string | null;
  title: string | null;
  done: number;
  total: number;
}
// A phase of a plan the Graph drills into, at its first tasks.md line.
interface PhaseLine {
  id: string | null;
  title: string | null;
  count: number;
  line: number;
}
// A text input, or null.
const nonEmpty = (value: unknown) =>
  typeof value === "string" && value ? value : null;
const NO_PHASE = "(none)";

// The plans the Graph drills into: each stored plan with its epic and its
// phases in tasks.md order, with task counts. Titles come from records.
function graphPlans(store: Store, data: Snapshot) {
  const plans = optionalList<Plan>(store, "plans").filter(
      (plan) =>
        !plan.deletedAt && plan.kind !== "conversation" && !plan.epicFolder,
    ),
    byPlan = new Map<string, Map<string | null, PhaseLine>>();
  for (const task of data.tasks) {
    if (!task.planId) continue;
    const key = task.phase?.id ?? null,
      phases = byPlan.get(task.planId) ?? new Map<string | null, PhaseLine>(),
      entry = phases.get(key) ?? {
        id: key,
        title: task.phase?.title ?? null,
        count: 0,
        line: task.source?.lineStart ?? Infinity,
      };
    entry.count++;
    entry.line = Math.min(entry.line, task.source?.lineStart ?? Infinity);
    phases.set(key, entry);
    byPlan.set(task.planId, phases);
  }
  // Members in their epic's order, then every other plan by title.
  const rank = (plan: Plan) => {
    const epic = epicOfPlan(data, plan.id);
    return epic ? epic.listed.indexOf(plan.id) : Infinity;
  };
  return plans
    .filter((plan) => byPlan.has(plan.id))
    .sort(
      (a, b) =>
        rank(a) - rank(b) || (a.title || a.id).localeCompare(b.title || b.id),
    )
    .map((plan) => ({
      id: plan.id,
      title: plan.title || plan.id,
      spec: plan.spec ?? null,
      epic: epicOfPlan(data, plan.id)?.id ?? null,
      phases: [...(byPlan.get(plan.id)?.values() ?? [])]
        .sort(
          (a, b) =>
            Number(a.id === null) - Number(b.id === null) || a.line - b.line,
        )
        .map(({ id, title, count }) => ({ id, title, count })),
    }));
}

// Leaves that are running or have delivery records: their session bindings,
// runs, evidence, integration and pull requests. Records from tables added by
// later tasks (`task_deliveries`, `task_worktrees`) are passed through as-is.
// One delivery's review rounds (§5.2, R36.12): per subject commit, each
// role's verdict, model, stale mark, findings with closure state, and a link
// to its session. A verdict on any commit but the delivery's current one is
// stale and counts for nothing.
export function reviewRounds(delivery: DeliveryRow | null | undefined) {
  const findings = new Map<string, { state?: string }>(
      deliveryFindings(delivery).map(
        (finding: { ref: string; state?: string }) => [finding.ref, finding],
      ),
    ),
    current = delivery?.commit;
  const verdicts = (delivery?.verifications || []).map((entry) => {
    const commit = entry.commit ?? null,
      role = entry.role || "checks";
    return {
      role,
      attempt: entry.attempt,
      outcome: entry.outcome,
      verdict:
        entry.verdict ??
        (entry.outcome === "accepted"
          ? "approved"
          : entry.outcome === "rejected"
            ? "changes-requested"
            : null),
      model: entry.model ?? null,
      served: entry.served?.model ?? null,
      commit,
      stale: commit !== current,
      cause: entry.cause ?? null,
      at: entry.at ?? null,
      slot: entry.slot ?? null,
      link: entry.slot ? sessionUrl(entry.slot) : null,
      checks: entry.checks ?? [],
      findings: (entry.findings || []).map((finding) => {
        const ref = `${entry.attempt}:${role}:${finding.id}`,
          known = findings.get(ref);
        return {
          ref,
          kind: finding.kind,
          paths: finding.paths,
          text: finding.text,
          state: known?.state ?? "open",
        };
      }),
      closures: entry.closures ?? [],
    };
  });
  const rounds = new Map<
    string | null,
    { commit: string | null; current: boolean; verdicts: typeof verdicts }
  >();
  for (const verdict of verdicts) {
    const round = rounds.get(verdict.commit) ?? {
      commit: verdict.commit,
      current: verdict.commit === current,
      verdicts: [],
    };
    round.verdicts.push(verdict);
    rounds.set(verdict.commit, round);
  }
  return [...rounds.values()];
}

// `destinations` says where a chat opens: {standalone, links} (direct-links
// D2).
// The newest worker attempt of a task's bindings.
const newestAttempt = (rows: SessionBinding[]) =>
  Math.max(
    0,
    ...rows
      .filter((row) => row.role === "worker")
      .map((row) => row.attempt ?? 1),
  );

export function deliveryView(
  store: Store,
  data: Snapshot,
  {
    destinations = {},
    state = { limits: DELIVERY_DEFAULTS },
  }: { destinations?: Destinations; state?: StateContext } = {},
) {
  const byTask = <T extends { taskId?: unknown }>(rows: T[]) => {
    const map = new Map<string, T[]>();
    for (const row of rows) {
      if (!row || typeof row.taskId !== "string") continue;
      map.set(row.taskId, [...(map.get(row.taskId) ?? []), row]);
    }
    return map;
  };
  const bindingRows = optionalList<SessionBinding>(store, "session_bindings");
  // Live `process` sessions read their status, log tail, cost and attach
  // command from this machine's supervisor (R98.1); none, no read.
  const processDetails = processSessionDetails(
    bindingRows
      .filter(
        (b) =>
          b?.executor === "process" &&
          !["closed", "lost", "gone"].includes(b.status ?? ""),
      )
      .map((b) => b.slot),
    machineAvoozlPaths(),
  );
  const bindings = byTask(bindingRows),
    // Worker starts queued but not bound yet.
    starting = new Set(
      optionalList<StartRequest>(store, "session_requests")
        .filter(
          (row) =>
            row.kind === "start" &&
            ["pending", "claimed"].includes(row.state ?? "") &&
            (row.request?.role ?? "worker") === "worker" &&
            !bindingRows.some(
              (b) =>
                b?.taskId === row.request?.task &&
                b.role === "worker" &&
                (b.attempt ?? 1) === (row.request?.attempt ?? 1),
            ),
        )
        .map((row) => row.request?.task),
    ),
    evidence = byTask(optionalList<EvidenceRow>(store, "evidence")),
    deliveries = byTask(optionalList<DeliveryRow>(store, "task_deliveries")),
    worktrees = byTask(
      optionalList<{ id: string; taskId?: unknown }>(store, "task_worktrees"),
    ),
    live = liveSessions(store),
    claimed = claimedLeaves(store),
    archivedOf = archivedPlanOf(store),
    unreachableCrews = new Set<string | undefined>(
      (
        store.getMeta<{ instances?: { id: string; reachable?: boolean }[] }>(
          "crews.snapshot",
        )?.instances || []
      )
        .filter((i) => i.reachable === false)
        .map((i) => i.id),
    ),
    // Branch, pull request, checks and landed commit from stored records
    // only (R92.1-R92.3); In flight draws its chips from these (R92.6).
    taskLinkSets = linkSets(store, { data }).tasks;
  const items = [];
  for (const task of data.tasks) {
    if (taskKind(task) !== "leaf") continue;
    const id = task.id,
      pullRequests = task.github?.pullRequests || [],
      links: unknown[] = Array.isArray(task.evidence) ? task.evidence : [];
    if (
      !DELIVERY_STATUSES.has(task.status ?? "") &&
      !bindings.has(id) &&
      !evidence.has(id) &&
      !deliveries.has(id) &&
      !worktrees.has(id) &&
      !task.integration &&
      !pullRequests.length &&
      !links.length &&
      !task.github?.unlinked &&
      !starting.has(id)
    )
      continue;
    items.push({
      id,
      title: task.title ?? id,
      // Its plan, epic and phase, from records (Requirement 59.10).
      planId: task.planId ?? null,
      epic: taskEpic(data, task),
      phase: task.phase ?? null,
      // A sub-issue link GitHub refused or the cap left out (R59.9, R59.15).
      subIssue: task.github?.unlinked ?? null,
      status: task.status ?? null,
      complete: taskDone(task, (status) => statusComplete(data, status)),
      repository: taskRepository(task),
      ...ownership(task),
      // A task in a quota limit with no live session (§D10): its state.
      quota: live.has(id)
        ? null
        : quotaState(deliveries.get(id)?.[0] as Delivery | undefined, state),
      sessions: (bindings.get(id) || [])
        .map((binding) => ({
          slot: binding.slot,
          role: binding.role,
          attempt: binding.attempt,
          title: binding.title ?? null,
          status: binding.status ?? null,
          statusAt: binding.statusAt ?? null,
          boundAt: binding.boundAt ?? null,
          model: binding.model ?? null,
          // The crew, agent, and why (R41.9, R53.10).
          agent: binding.agent ?? null,
          crew: binding.crew ?? "local",
          crewUnreachable: unreachableCrews.has(binding.crew),
          sessionReason: binding.sessionReason ?? null,
          // What Kiro Crew said the session ran on; null from a Kiro Crew
          // that does not report it, whose requested model is trusted.
          served: servedOf(binding.served),
          commit: binding.commit ?? null,
          executor: binding.executor ?? "kirocrew",
          // A child has no Kiro Crew chat to open; In flight shows its
          // attach command instead.
          link:
            binding.executor === "process" || binding.crew
              ? null
              : sessionUrl(binding.slot),
          ...(processDetails.has(binding.slot)
            ? { process: processDetails.get(binding.slot) }
            : {}),
          // The worker's state and words (§D3, §D10); null once it ended.
          workerState: sessionState(
            binding,
            deliveries.get(id)?.[0] as Delivery | undefined,
            (binding.attempt ?? 1) >= newestAttempt(bindings.get(id) || []),
            state,
          ),
        }))
        .map((session) => ({
          ...session,
          // Where this exact attempt opens (direct-links D2).
          open: attemptDestination(session, destinations),
        }))
        .sort((a, b) => a.attempt - b.attempt || a.role.localeCompare(b.role)),
      // A worker start queued and not bound yet: Waiting for worker chat.
      starting: starting.has(id),
      // The serial run this task starts: its members and how many are done.
      run: runView(
        store,
        task,
        Math.max(
          1,
          ...(bindings.get(id) || [])
            .filter((b) => b.role === "worker")
            .map((b) => b.attempt ?? 1),
        ),
      ),
      evidence: [
        ...links.map((text) => ({ text: String(text) })),
        ...(evidence.get(id) || []).map((record) => ({
          id: record.id,
          kind: record.kind ?? null,
          commit: record.commit ?? null,
          text: Array.isArray(record.argv) ? record.argv.join(" ") : null,
          exitCode: Number.isInteger(record.exitCode) ? record.exitCode : null,
          at: record.startedAt ?? null,
        })),
      ],
      integration: task.integration
        ? {
            commit: task.integration.commit ?? null,
            branch: task.integration.branch ?? null,
            at: task.integration.at ?? task.integration.landedAt ?? null,
          }
        : null,
      pullRequests: pullRequests.map((pull) => ({
        number: pull.number ?? null,
        url: typeof pull.url === "string" ? pull.url : null,
        merged: pull.merged === true || Boolean(pull.mergedAt),
      })),
      deliveries: deliveries.get(id) || [],
      rounds: (deliveries.get(id) || []).flatMap(reviewRounds),
      worktrees: worktrees.get(id) || [],
      waiting: waitingState(deliveries.get(id), live.has(id)),
      links: taskLinkSets[id] ?? null,
      needsYou: needsYou(task),
      // The $spent / $cap chip (§4.17).
      noSession: statusWithoutSession(task, live, claimed),
      handSetReview: statusWithoutSession(task, live, claimed) !== null,
      nextAction: task.nextAction ?? null,
      planArchived: archivedOf(task),
    });
  }
  // `report` rule sets (§4.9): content that was written and matched.
  const contentReports = optionalList(store, "content_reports").map((row) => ({
    id: row.id,
    set: row.set,
    rule: row.rule,
    boundary: row.boundary,
    target: row.target,
    line: row.line ?? null,
    taskId: row.taskId ?? null,
    version: row.version ?? null,
    at: row.at ?? null,
  }));
  return { revision: data.revision, items, contentReports };
}

// Open conflicts and decisions: open decisions on tasks, tasks that need a
// person, sessions that ended under unfinished tasks, and active
// runs that share a resource.
// Issue Radar's hold on a GitHub leaf (github-crew.mjs), in plain words for
// Needs you (R52.10); null for any other decision.
function crewHoldText(task: Task) {
  const hold = task.crewHold;
  if (!hold || !String(task.decision || "").startsWith("crew-")) return null;
  return hold.kind === "needs-human"
    ? `An Issue Radar crew added "${hold.label}" to issue #${hold.number}: it needs a person. Answer it on GitHub; dependents wait until the label comes off.`
    : `Issue #${hold.number} has Issue Radar's in-progress label "${hold.label}" but is no longer ready. Avoozl does not stop the crew; dependents wait until the label comes off or the task is ready again.`;
}

// Where In flight opens a chat (direct-links D2).
type Destinations = Parameters<typeof attemptDestination>[1];
// One review verdict a delivery records.
interface Verification {
  commit?: string;
  role?: string;
  attempt?: number;
  outcome?: string;
  verdict?: string;
  model?: string;
  served?: { model?: string } | null;
  cause?: string;
  at?: string;
  slot?: string;
  checks?: { isolation?: string }[];
  findings?: Finding[];
  closures?: Closure[];
  [key: string]: unknown;
}
// One `task_deliveries` row, as these views read it.
interface DeliveryRow {
  id: string;
  taskId: string;
  commit?: string;
  state?: string;
  cause?: string;
  decisionNotifiedAt?: string;
  decisionStage?: string;
  updatedAt?: unknown;
  verifications?: Verification[];
  [key: string]: unknown;
}
// One `session_requests` row: a session start not bound yet.
interface StartRequest {
  id: string;
  kind?: string;
  state?: string;
  request?: { role?: string; task?: string; attempt?: number };
}
// One `evidence` row.
interface EvidenceRow {
  id: string;
  taskId: string;
  kind?: string;
  commit?: string;
  argv?: unknown;
  exitCode?: unknown;
  startedAt?: string;
}
// One `content_decisions` row (content rules §4.9).
interface ContentDecision {
  id: string;
  state?: string;
  kind?: string;
  taskId?: string;
  set?: string;
  rules?: string[];
  boundary?: string;
  target?: string;
  file?: string;
  line?: number;
  reason?: string;
  source?: unknown;
  openedAt?: string;
}
// A stored plan with its archive marks (plan.archive).
type ArchivedPlan = Plan & {
  archivedBy?: string;
  events?: { at?: unknown }[];
};
// One spec folder's summary, as plan.specs lists it.
interface SpecSummary {
  name: string;
  root?: string | null;
  title?: string;
  kind?: string | null;
  members?: unknown[];
  folder?: string;
  flat?: boolean;
  type?: unknown;
  category?: unknown;
  categoryProblem?: unknown;
  counts?: { error?: number };
  modifiedAt?: string | null;
  plan?: {
    id: string;
    state?: string;
    approved?: boolean;
    changed?: boolean;
  } | null;
}

// What Kiro Crew said a session ran on; null from a Kiro Crew that does not
// report it, whose requested model is trusted.
function servedOf(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const served: { model?: unknown; withheld?: unknown; changed?: unknown } =
    value;
  return {
    model: served.model ?? null,
    withheld: served.withheld === true,
    changed: served.changed === true,
  };
}

// One Needs you item.
export interface NeedsYouItem {
  kind?: string;
  id?: string;
  taskId?: string | null;
  reason?: unknown;
  [key: string]: unknown;
}

// Rows whose subject is not the task they name: a stopped line names its
// fix task, a paused lane and an unread session the task they ran. The
// stop, the lane and the session still need a person whatever that task
// became. An untick row asks about a done task by design.
const NOT_ABOUT_TASK = new Set([
  "line-stopped",
  "lane-closed",
  "unread-session",
]);

// The one guard every Needs you row passes, whatever made it: a row that
// names a task shows only while that task exists and is not archived or
// done, since nothing on a gone, archived or done task is left for a
// person to do there. A row with no words saying what to do never shows.
export function liveTaskRows<T extends NeedsYouItem>(
  data: Snapshot,
  items: T[],
) {
  const byId = new Map(data.tasks.map((task) => [task.id, task])),
    complete = (status: string | undefined) => statusComplete(data, status);
  return items.filter((item) => {
    // Every row says what the person can do, in its detail or title.
    if (!String(item.detail ?? item.title ?? "").trim()) return false;
    if (!item.taskId || NOT_ABOUT_TASK.has(String(item.reason))) return true;
    const task = byId.get(item.taskId);
    if (!task || task.archivedAt) return false;
    return item.kind === "untick" || !taskDone(task, complete);
  });
}

export function conflictsView(
  store: Store,
  data: Snapshot,
): {
  revision?: number;
  items: NeedsYouItem[];
  target?: unknown;
} {
  const live = liveSessions(store),
    claimed = claimedLeaves(store),
    archivedOf = archivedPlanOf(store),
    deliveries = new Map(
      optionalList<DeliveryRow>(store, "task_deliveries").map((delivery) => [
        delivery.taskId,
        delivery,
      ]),
    );
  const complete = (status: string | undefined) => statusComplete(data, status),
    byId = new Map(data.tasks.map((task) => [task.id, task])),
    items: NeedsYouItem[] = [];
  for (const task of data.tasks) {
    if (task.decision)
      items.push({
        kind: "decision",
        taskId: task.id,
        ...ownership(task),
        title: task.title ?? task.id,
        detail: crewHoldText(task) ?? String(task.decision),
        // A run gate hold opens when it held, and is overdue once its one
        // reminder went (stalled-work.ts heldPullNotices).
        ...(task.labeledPull?.gate
          ? {
              openedAt: task.labeledPull.gate.since,
              ...(task.labeledPull.gate.remindedAt ? { overdue: true } : {}),
            }
          : {}),
      });
    // A tick taken out of tasks.md on the base branch, on a done task: it
    // stays done until a person says (spec-ticks.mjs).
    if (task.untick && complete(task.status))
      items.push({
        kind: "untick",
        taskId: task.id,
        ...ownership(task),
        title: task.title ?? task.id,
        detail: `Its tick was taken out of tasks.md on ${task.untick.branch}, but the task is done. Reopen it, or keep it done.`,
        openedAt: task.untick.at,
      });
    if (!complete(task.status) && task.status === "blocked")
      items.push({
        kind: "needs-human",
        taskId: task.id,
        ...ownership(task),
        title: task.title ?? task.id,
        reason: "blocked",
        detail: "Task is blocked.",
      });
    // A decision on the task already asks the owner; one item is enough.
    const orphan = task.decision
      ? null
      : statusWithoutSession(task, live, claimed);
    if (orphan)
      items.push({
        kind: "needs-human",
        taskId: task.id,
        ...ownership(task),
        title: task.title ?? task.id,
        reason: "hand-set-review",
        status: orphan,
        detail: `${noSessionLine(orphan)}.${task.nextAction ? ` Next: ${task.nextAction}` : ""}`,
      });
  }
  // Ready manual tasks wait for a person to do them (R61.11).
  const manual = manualWaitingIds(
    data,
    workspaceRepositories(store).map((entry) => entry.id),
  );
  for (const id of manual) {
    const task = byId.get(id);
    if (!task || taskDone(task, complete)) continue;
    items.push({
      kind: "needs-human",
      taskId: id,
      ...ownership(task),
      title: task.title ?? id,
      reason: "manual-ready",
      detail:
        "This manual task is ready. Review its approval criteria and referenced material, then Mark done in its drawer.",
    });
  }
  items.push(...reviewGroups(store, data));
  const bindings = optionalList<SessionBinding>(store, "session_bindings"),
    starting = new Set(
      optionalList<StartRequest>(store, "session_requests")
        .filter((row) => ["pending", "claimed"].includes(row.state ?? ""))
        .map((row) => row.request?.task),
    );
  for (const binding of bindings) {
    const task = byId.get(binding.taskId);
    // Workers and reviewers close their chats after every attempt and
    // round, and the tick retries an ended attempt on its own. An ended
    // session needs a person only when its delivery stopped for a decision
    // (retries used up, a second vanish) and nothing newer runs or waits
    // to start: then the task's newest session is the row (stalled-workers
    // SW3.4, SW4.4).
    const delivery = task ? deliveries.get(task.id) : null;
    if (
      !task ||
      taskDone(task, complete) ||
      delivery?.state !== "decision" ||
      stopDismissed(delivery) ||
      !(
        FINAL_STATUSES.has(binding.status ?? "") || binding.status === "gone"
      ) ||
      binding.dismissedAt ||
      live.has(task.id) ||
      starting.has(task.id) ||
      bindings.some(
        (other) =>
          other.taskId === task.id &&
          String(other.boundAt) > String(binding.boundAt),
      )
    )
      continue;
    items.push({
      kind: "stale-session",
      taskId: task.id,
      ...ownership(task),
      title: task.title ?? task.id,
      detail:
        checkpointDetail(delivery) ??
        `Avoozl stopped this task${delivery.cause ? `: ${delivery.cause.replace(/\.+$/, "")}` : ""}. It will not try again by itself. Open the chat to see where it stopped, then press Retry delivery.`,
      slot: binding.slot,
      link: sessionUrl(binding.slot),
      deliveryState: delivery.state,
    });
  }
  // A stopped delivery with no ended-session row (it never had a session,
  // or its row was dismissed) still asks a person, once.
  const sessionRows = new Set(
    items
      .filter((item) => item.kind === "stale-session")
      .map((item) => item.taskId),
  );
  for (const task of data.tasks) {
    const delivery = deliveries.get(task.id);
    if (
      complete(task.status) ||
      delivery?.state !== "decision" ||
      stopDismissed(delivery) ||
      sessionRows.has(task.id) ||
      live.has(task.id) ||
      starting.has(task.id)
    )
      continue;
    // The newest ended session still shows why it stopped.
    const ended = bindings
      .filter(
        (binding) =>
          binding.taskId === task.id &&
          (FINAL_STATUSES.has(binding.status ?? "") ||
            binding.status === "gone"),
      )
      .sort((a, b) => String(b.boundAt).localeCompare(String(a.boundAt)))[0];
    items.push({
      kind: "needs-human",
      taskId: task.id,
      ...ownership(task),
      title: task.title ?? task.id,
      reason: "delivery-decision",
      deliveryState: delivery.state,
      detail:
        checkpointDetail(delivery) ??
        delivery.cause ??
        "This delivery stopped and waits for a person to retry it.",
      openedAt:
        delivery.decisionNotifiedAt ??
        (typeof delivery.updatedAt === "string" ? delivery.updatedAt : null),
      ...(ended ? { slot: ended.slot, link: sessionUrl(ended.slot) } : {}),
    });
  }
  // A quota limit whose fallback is refused (stalled-workers §D3, §D10):
  // the state's words say why and where to fix it.
  // shortcut: the retry time uses the default quotaRetryMinutes, not the
  // workspace's setting; pass the policy when this view reads it.
  for (const task of data.tasks) {
    const delivery = deliveries.get(task.id),
      state = quotaState(delivery as Delivery | undefined, {
        limits: DELIVERY_DEFAULTS,
      });
    if (
      complete(task.status) ||
      state?.state !== "quota-refused" ||
      live.has(task.id)
    )
      continue;
    const text = workerStateText(state, { now: Date.now() });
    items.push({
      kind: "needs-human",
      taskId: task.id,
      ...ownership(task),
      title: task.title ?? task.id,
      reason: "fallback-refused",
      deliveryState: delivery?.state,
      detail: `${text.cause} ${text.next}`,
      openedAt: state.since,
    });
  }
  // Content rules (§4.9): a blocked write or an unavailable rule set. The
  // item names set, rule, boundary, target and line, never the matched text;
  // the page reads the line again on demand (content.show).
  for (const decision of optionalList<ContentDecision>(
    store,
    "content_decisions",
  )) {
    if (decision.state !== "open") continue;
    const task = decision.taskId ? byId.get(decision.taskId) : null;
    items.push({
      kind:
        decision.kind === "unavailable"
          ? "content-unavailable"
          : "content-match",
      id: decision.id,
      taskId: decision.taskId ?? null,
      ...(task ? ownership(task) : {}),
      title:
        decision.kind === "unavailable"
          ? `Rule set ${decision.set} is unavailable`
          : `Content rule ${decision.set} blocked ${decision.target}`,
      detail:
        decision.kind === "unavailable"
          ? `Nothing it covers is written: ${decision.reason}.`
          : `Rule ${(decision.rules ?? []).join(", ")} at ${decision.file || decision.target}${decision.line ? ` line ${decision.line}` : ""} (${decision.boundary}).`,
      set: decision.set,
      rules: decision.rules ?? [],
      boundary: decision.boundary,
      target: decision.target ?? null,
      line: decision.line ?? null,
      readable: Boolean(decision.source),
      openedAt: decision.openedAt ?? null,
    });
  }
  // The tick failed three times in a row.
  items.push(...tickFailedItems(store));
  const shown = liveTaskRows(data, items);
  for (const item of shown) {
    const task = item.taskId ? byId.get(item.taskId) : null;
    item.planArchived = task ? archivedOf(task) : null;
  }
  return { revision: data.revision, items: shown };
}

// Everything the page's task drawer shows for one task, from the reads the
// other views already make: the task row (`detail`, from task.get), its node
// in graph.view, its delivery.view item, its conflicts.view items, and its
// plan. Writes nothing. `locked` says why the page must not write the row
// and drafts a plan change instead: GitHub owns it, or it
// came from a plan whose current text is approved.
export function taskDetailView(
  store: Store,
  data: Snapshot,
  detail: Task,
  {
    plan = null,
    approved = false,
    destinations,
  }: {
    plan?: Plan | null;
    approved?: boolean;
    destinations?: Destinations;
  } = {},
) {
  const id = detail.id,
    graph = graphView(store, data, {}),
    node = graph.tasks.find((task) => task.id === id) || null,
    titles = new Map(
      data.tasks.map((task) => [task.id, task.title ?? task.id]),
    ),
    blocking = data.edges.filter((edge) => BLOCKING.has(edge.kind)),
    satisfied = new Map(
      graph.edges.map((edge) => [
        `${edge.from}\u0000${edge.to}\u0000${edge.kind}`,
        edge.satisfied,
      ]),
    ),
    edge = (e: Edge, other: string) => ({
      id: other,
      title: titles.get(other) ?? other,
      kind: e.kind,
      condition: e.condition ?? null,
      satisfied:
        satisfied.get(`${e.from}\u0000${e.to}\u0000${e.kind}`) ?? false,
    }),
    delivery =
      deliveryView(
        store,
        {
          ...data,
          tasks: data.tasks.filter((task) => task.id === id),
        },
        { destinations },
      ).items[0] || null,
    conflicts = conflictsView(store, data).items.filter(
      (item) => item.taskId === id,
    ),
    authority = taskAuthority(detail);
  // Wave: one more than the highest wave this task waits on.
  const before = new Map<string, string[]>();
  for (const e of blocking)
    before.set(e.to, [...(before.get(e.to) ?? []), e.from]);
  const waves = new Map<string, number>(),
    visiting = new Set<string>();
  const wave = (task: string): number => {
    const known = waves.get(task);
    if (known !== undefined) return known;
    if (visiting.has(task)) return 0;
    visiting.add(task);
    const value = 1 + Math.max(0, ...(before.get(task) || []).map(wave));
    visiting.delete(task);
    waves.set(task, value);
    return value;
  };
  const locked =
    authority === "github"
      ? {
          reason: "github",
          message:
            detail.github?.origin === "design"
              ? "GitHub owns this task. Change its plan and approve it; the tick updates the issue."
              : "GitHub owns this task. Edit the issue on GitHub; the next sync reads it.",
        }
      : plan && approved
        ? {
            reason: "approved-spec",
            message: `This task comes from the approved spec ${plan.title || plan.id}. Its title, description and steps are the spec's: change them there.`,
          }
        : null;
  const timeline = taskTimeline(detail, delivery);
  return {
    revision: data.revision,
    task: {
      id,
      title: detail.title ?? id,
      summary: detail.summary?.trim() ?? "",
      acceptance: detail.acceptance || [],
      // The repository's checks, which every task runs.
      // A plugin check shows by name, plugin and stage only (PK6.2).
      checks: repositoryChecks(
        store.get("repositories", taskRepository(detail) || ""),
        pluginChecksOf(store),
      ).map((check) =>
        check.source === "plugin"
          ? `${check.name} (plugin ${check.plugin?.id}, ${check.stage} stage)`
          : check.name === checkCommand(check)
            ? check.name
            : `${check.name}: ${checkCommand(check)}${check.paths ? ` (for ${check.paths.join(", ")})` : ""}`,
      ),
      // Its plugin checks' results and decide answers (plugin-checks PK8).
      pluginChecks: taskPluginChecks(store, id),
      // Its plan's epic and its phase inside the plan (Requirement 59).
      epic: taskEpic(data, detail),
      epicTitle: epicOfPlan(data, detail.planId)?.title ?? null,
      phase: detail.phase ?? null,
      kind: taskKind(detail),
      authority,
      route: taskRoute(),
      completion: taskCompletion(detail),
      repository: taskRepository(detail),
      status: detail.status ?? null,
      state: node?.state ?? null,
      ready: node?.ready ?? false,
      needsReview: Boolean(detail.needsReview),
      decision: detail.decision ?? null,
      handSetReview: node?.handSetReview ?? false,
      noSession: node?.noSession ?? null,
      nextAction: detail.nextAction ?? null,
      planArchived: node?.planArchived ?? null,
      owner: detail.owner ?? null,
      issue: issueLink(detail),
      wave: wave(id),
      context: detail.context || "",
      // A step only a person does (R61.9, R61.12): Mark done, and how it
      // was marked.
      manual: node?.manual ?? false,
      manualDone: node?.manualDone ?? null,
      // Show on the issue applies only to a task with an issue (R61.23).
    },
    origin: taskOrigin(detail, data, plan),
    plan: plan && {
      id: plan.id,
      title: plan.title ?? plan.id,
      spec: plan.spec ?? null,
      state: plan.state ?? null,
      approved,
    },
    locked,
    waitsOn: blocking.filter((e) => e.to === id).map((e) => edge(e, e.from)),
    blocks: blocking.filter((e) => e.from === id).map((e) => edge(e, e.to)),
    delivery,
    conflicts,
    timeline,
    // The drawer's Timing fold (§8.4): stages, spans and their sources.
    timing: taskFlow(store, detail),
    // The Links box (R92.5): branch, PR, checks, landed commit and issue,
    // from stored records only. No GitHub call.
    links: taskLinks(store, id),
    // Each feedback item routed to the task, and what became of it (PF6).
    feedback: feedbackShown(store, (row) => row.taskId === id),
    // Its early review pull request and checkpoints (PF12.6), or null.
    earlyReview: earlyReviewShown(store, id),
  };
}

// Where a task came from, from the links its row records: a GitHub issue,
// a spec folder, a stored plan, a checkbox in an imported Markdown file, or
// a captured prompt. `sources` are the file lines it was made from, each
// readable with document.get when the workspace still has that file.
export function taskOrigin(
  task: Partial<Task> & { id: string },
  data: { documents?: Record<string, { [key: string]: unknown }> },
  plan: { id: string; title?: string } | null = null,
) {
  const sources = taskSourceRefs(task)
    .filter((ref) => typeof ref.document === "string")
    .map((ref) => {
      const doc = data.documents?.[ref.document];
      return {
        document: ref.document,
        title: doc?.title ?? null,
        lineStart: Number.isInteger(ref.lineStart) ? ref.lineStart : null,
        lineEnd: Number.isInteger(ref.lineEnd) ? ref.lineEnd : null,
        checked: typeof ref.checked === "boolean" ? ref.checked : null,
        readable: Boolean(doc),
      };
    });
  const spec = specOf(task),
    origin = task.github?.origin ?? null,
    lines = (s: { lineStart?: number | null; lineEnd?: number | null }) =>
      s.lineStart
        ? s.lineEnd && s.lineEnd !== s.lineStart
          ? `, lines ${s.lineStart}–${s.lineEnd}`
          : `, line ${s.lineStart}`
        : "";
  const base = {
    sources,
    spec,
    plan: plan ? { id: plan.id, title: plan.title ?? plan.id } : null,
  };
  if (origin === "issue")
    return {
      ...base,
      kind: "github-issue",
      label: "A GitHub issue",
      text: "Avoozl read this task from an issue someone opened on GitHub. The issue is the record.",
    };
  if (spec)
    return {
      ...base,
      kind: "spec",
      label: `Spec ${spec}`,
      text: `Approving the spec folder ${spec} made this task${sources[0] ? `, from ${sources[0].document}${lines(sources[0])}` : ""}.`,
    };
  if (plan)
    return {
      ...base,
      kind: "plan",
      label: `Plan ${plan.title ?? plan.id}`,
      text: `Approving the stored plan ${plan.title ?? plan.id} made this task.`,
    };
  if (sources.length) {
    const first = sources[0],
      ticked =
        first.checked === null
          ? ""
          : first.checked
            ? " The box was ticked then, so it was recorded as done."
            : " The box was not ticked then.";
    return {
      ...base,
      kind: "imported",
      label: `Imported from ${first.document}`,
      text: `Avoozl made this task from a checklist item in ${first.document}${lines(first)} when it imported the workspace's Markdown plans.${ticked} Edits in Avoozl are what count now; the file is history.${
        /^plan-[0-9a-f]{18}$/.test(task.id)
          ? " Its ID is a hash of the file and the item, so a new import gives it the same ID."
          : ""
      }`,
    };
  }
  if (task.capture || task.prompt)
    return {
      ...base,
      kind: "captured",
      label: "A captured prompt",
      text: "Someone described this task in a prompt, and Avoozl captured it as a draft.",
      prompt:
        typeof task.prompt === "string" ? task.prompt.slice(0, 2000) : null,
    };
  return {
    ...base,
    kind: "unknown",
    label: "Not recorded",
    text: "The task row records no plan, file, issue or prompt it came from. It was likely added by hand.",
  };
}

// One task's events, newest first, from the rows' own times: the task row,
// its sessions, evidence, deliveries and integration. Avoozl keeps no
// separate task event log, so this is what "history" means on the page.
const unsandboxed = (check: { isolation?: string } | null | undefined) =>
  check?.isolation === "unconfined";

function taskTimeline(
  task: Task,
  delivery: ReturnType<typeof deliveryView>["items"][number] | null | undefined,
) {
  return [
    task.updatedAt && { at: task.updatedAt, text: "Task row changed" },
    ...(delivery?.sessions || []).flatMap((s) => [
      s.boundAt && {
        at: s.boundAt,
        text: `${s.role} attempt ${s.attempt} started`,
      },
      s.statusAt && {
        at: s.statusAt,
        text: `${s.role} attempt ${s.attempt} is ${s.status}`,
      },
    ]),
    ...(delivery?.evidence || []).map(
      (e) =>
        "at" in e &&
        e.at && { at: e.at, text: `Evidence: ${e.kind || "record"}` },
    ),
    ...(delivery?.deliveries || []).map(
      (d) =>
        typeof d.updatedAt === "string" && {
          at: d.updatedAt,
          text: `Delivery is ${d.state}`,
        },
    ),
    delivery?.integration?.at && {
      at: delivery.integration.at,
      text: `Integrated ${String(delivery.integration.commit || "").slice(0, 12)}`,
    },
    // Checks that ran with no isolation say so.
    ...(delivery?.deliveries || []).flatMap((d) =>
      (d.verifications || [])
        .filter((v) => (v.checks || []).some(unsandboxed))
        .map((v) => ({
          at: v.at,
          text: `Checks at ${String(v.commit || d.commit || "").slice(0, 12)} ran not sandboxed`,
        })),
    ),
  ]
    .filter(
      (entry): entry is { at: string; text: string } =>
        typeof entry === "object" &&
        entry !== null &&
        typeof entry.at === "string",
    )
    .sort((a, b) => b.at.localeCompare(a.at));
}

// The Dashboard's Recent activity (activity.recent): the newest task events
// across the workspace, newest first. Writes nothing.
export function activityView(
  store: Store,
  data: Snapshot,
  { limit = 50 }: { limit?: unknown } = {},
) {
  const max = Math.max(1, Math.min(Number(limit) || 50, 200)),
    delivery = new Map(
      deliveryView(store, data).items.map((item) => [item.id, item]),
    ),
    items: { at: string; text: string; taskId: string; title: string }[] = [];
  for (const task of data.tasks)
    for (const entry of taskTimeline(task, delivery.get(task.id)))
      items.push({ ...entry, taskId: task.id, title: task.title ?? task.id });
  items.sort(
    (a, b) => b.at.localeCompare(a.at) || a.taskId.localeCompare(b.taskId),
  );
  return { revision: data.revision, items: items.slice(0, max) };
}

// Whether a task belongs to a plan: its stored plan ID, or, for a spec
// folder, a source reference inside that folder. Both are links a person or
// an approval recorded; nothing is matched by title.
export function inPlan(
  task: Partial<Task>,
  {
    plan = null,
    spec = null,
  }: { plan?: string | null; spec?: string | null } = {},
) {
  if (plan && task.planId === plan) return true;
  if (!spec) return false;
  const folder = `${DEFAULT_SPECS_PATH}/${spec}/`;
  return taskSourceRefs(task).some(
    (ref) =>
      typeof ref.document === "string" && ref.document.startsWith(folder),
  );
}

// The spec folder a task came from, by the same links inPlan reads: a source
// reference under .kiro/specs/<name>/ (Requirement 59.6). Null when it has
// none.
// shortcut: these older source references were written under the default
// specs path; read the repository's specs.path if a custom one ever
// writes them.
export function specOf(task: Partial<Task>) {
  const prefix = `${DEFAULT_SPECS_PATH}/`,
    folder = (document: unknown) =>
      typeof document === "string" && document.startsWith(prefix)
        ? (document.slice(prefix.length).match(/^([^/]+)\//)?.[1] ?? null)
        : null;
  for (const ref of taskSourceRefs(task)) {
    const name = folder(ref.document);
    if (name) return name;
  }
  return null;
}

const newest = (...values: unknown[]) =>
  values
    .filter((value) => typeof value === "string" && value)
    .sort()
    .at(-1) ?? null;

// A Plans row's archive state (plan.archive) and its archive events (`events`, apart from the revision `history`):
// who archived or unarchived it, and when, newest first.
const archiveFields = (plan: ArchivedPlan | null) => ({
  archived: plan?.archivedAt
    ? { at: plan.archivedAt, by: plan.archivedBy ?? null }
    : null,
  timeline: [...(plan?.events || [])]
    .filter((entry): entry is { at: string } => typeof entry?.at === "string")
    .sort((a, b) => b.at.localeCompare(a.at)),
});

// The Plans table (§8): one row per spec folder on disk, with its category
// from front-matter only, task
// counts, what is ready, running or needs a person, and its last change.
// `specs` is plan.specs's items, each with `modifiedAt` and `category`;
// `stored` is every live stored plan. Writes nothing.
export function plansTableView(
  store: Store,
  data: Snapshot,
  {
    specs = [],
    stored = [],
  }: { specs?: SpecSummary[]; stored?: ArchivedPlan[]; categoryOf?: unknown },
) {
  const graph = graphView(store, data, {}),
    state = new Map(graph.tasks.map((task) => [task.id, task.state]));
  const counts = (scope: { plan: string | null; spec: string }) => {
    const tasks = data.tasks.filter((task) => inPlan(task, scope)),
      leaves = tasks.filter((task) => taskKind(task) === "leaf"),
      of = (name: string) =>
        leaves.filter((task) => state.get(task.id) === name).length;
    return {
      tasks: {
        total: leaves.length,
        done: of("done"),
      },
      now: {
        ready: of("ready"),
        running: of("running"),
        needsYou: of("needs-you"),
      },
      phases: new Set(leaves.map((task) => task.phase?.id).filter(Boolean))
        .size,
      // Any of its tasks has a GitHub issue: the spec is on GitHub.
      onGitHub: tasks.some((task) => Boolean(task.github?.number)),
      changedAt: newest(...tasks.map((task) => task.updatedAt)),
    };
  };
  // The epic a plan belongs to, both sides agreeing (Requirement 59.2).
  const epicFields = (planId: string | null) => {
    const epic = epicOfPlan(data, planId);
    return { epic: epic?.id ?? null, epicTitle: epic?.title ?? null };
  };
  const status = (
    {
      plan,
      approved,
      changed,
    }: {
      plan: SpecSummary["plan"];
      approved?: boolean;
      changed?: boolean;
    },
    done: boolean,
  ) =>
    !plan
      ? "not imported"
      : changed
        ? "changed"
        : approved && done
          ? "done"
          : approved
            ? "approved"
            : plan.state || "draft";
  const rows: Record<string, unknown>[] = [];
  for (const spec of specs) {
    const ref = spec.plan,
      plan = ref ? stored.find((entry) => entry.id === ref.id) || null : null,
      summary = counts({ plan: spec.plan?.id ?? null, spec: spec.name });
    rows.push({
      key: `spec:${spec.root ?? ""}:${spec.name}`,
      kind: spec.kind === "epic" ? "epic" : "spec",
      ...(spec.kind === "epic" ? { members: spec.members ?? [] } : {}),
      ...epicFields(spec.plan?.id ?? null),
      name: spec.title || spec.name,
      spec: spec.name,
      folder: spec.flat ? `${spec.folder}${spec.name}.md` : spec.folder,
      planId: spec.plan?.id ?? null,
      type: spec.type,
      category: spec.category ?? null,
      categoryProblem: spec.categoryProblem ?? null,
      errors: spec.counts?.error ?? 0,
      status: status(
        {
          plan: spec.plan,
          approved: spec.plan?.approved,
          changed: spec.plan?.changed,
        },
        summary.tasks.total > 0 && summary.tasks.done === summary.tasks.total,
      ),
      ...summary,
      lastChange: newest(spec.modifiedAt, plan?.updatedAt, summary.changedAt),
      ...archiveFields(plan),
    });
  }
  for (const row of rows) delete row.changedAt;
  return { revision: data.revision, items: rows };
}

// The page's "Ask in a chat" seed (chat.context): one Markdown message with
// everything the page knows about the named conflict items or tasks, so a new
// Kiro Crew chat starts with the whole story. Writes nothing. The message
// asks the chat to explain and recommend and to change nothing until the
// person says so.
// shortcut: lists are cut at fixed sizes so the seed stays a reasonable
// first message; raise them if chats ask for the missing part.
const CONTEXT_TASKS = 300,
  CONTEXT_ITEMS = 100,
  CONTEXT_HISTORY = 12;

function sameItem(item: NeedsYouItem, key: NeedsYouItem) {
  return (
    item.kind === key.kind &&
    (item.taskId ?? null) === (key.taskId ?? null) &&
    (item.field ?? null) === (key.field ?? null) &&
    (item.slot ?? null) === (key.slot ?? null) &&
    (item.id ?? null) === (key.id ?? null)
  );
}

// Ask for help (design §8.9): a chat seeded with where the person is on the
// page, what it says, the settings there with their current values, and
// where the docs are. The page sends it; every field is clipped text.
const HELP_SETTINGS = 40;
const helpText = (value: unknown, max: number) =>
  typeof value === "string"
    ? value
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .trim()
        .slice(0, max)
    : "";

export function helpMessage(input: Record<string, unknown> = {}) {
  const raw = input.help,
    help: {
      page?: unknown;
      section?: unknown;
      says?: unknown;
      docs?: unknown;
      settings?: unknown;
    } = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const page = helpText(help.page, 100) || "Avoozl",
    section = helpText(help.section, 200),
    says = helpText(help.says, 2000),
    docs = helpText(help.docs, 300) || "README.md in the Avoozl repository",
    settings = (Array.isArray(help.settings) ? help.settings : [])
      .slice(0, HELP_SETTINGS)
      .map((s) => ({
        key: helpText(s?.key, 120),
        value: helpText(
          typeof s?.value === "string"
            ? s.value
            : JSON.stringify(s?.value ?? null),
          300,
        ),
      }))
      .filter((s) => s.key);
  return [
    "Context from the Avoozl page.",
    "Help me with this part of the Avoozl page. Use the avoozl skill and the docs named below. Do not save or change any setting, write any file, or start any session: tell me what to set, and I will save it on the page.",
    "",
    "## Where I am",
    `- Page: ${page}`,
    ...(section ? [`- Section: ${section}`] : []),
    ...(says ? [`- It says: ${says}`] : []),
    "",
    "## Settings here, as they are now",
    ...(settings.length
      ? settings.map((s) => `- ${s.key}: ${s.value}`)
      : ["- None."]),
    "",
    "## Docs",
    `- ${docs}`,
  ].join("\n");
}

export function chatContext(
  store: Store,
  data: Snapshot,
  input: Record<string, unknown> = {},
) {
  const keys = Array.isArray(input.items)
      ? input.items.slice(0, CONTEXT_ITEMS)
      : [],
    taskIds = Array.isArray(input.tasks)
      ? input.tasks
          .filter((id) => typeof id === "string")
          .slice(0, CONTEXT_ITEMS)
      : [],
    byId = new Map(data.tasks.map((task) => [task.id, task])),
    plans = new Map(store.list<Plan>("plans").map((plan) => [plan.id, plan])),
    conflicts = keys.length ? conflictsView(store, data).items : [],
    delivery = new Map(
      deliveryView(store, data).items.map((item) => [item.id, item]),
    ),
    graph = graphView(store, data, {}),
    state = new Map(graph.tasks.map((task) => [task.id, task.state])),
    lines: string[] = [];
  const taskLines = (id: string) => {
    const task = byId.get(id);
    if (!task) return [`- Task ${id}: not found in this workspace.`];
    const plan = task.planId ? plans.get(task.planId) : null,
      spec = specOf(task),
      waits = data.edges
        .filter((e) => e.to === id && BLOCKING.has(e.kind))
        .map((e) => e.from),
      history = taskTimeline(task, delivery.get(id)).slice(0, CONTEXT_HISTORY),
      epic = epicOfPlan(data, task.planId),
      issue = issueLink(task);
    return [
      `- Task: ${task.title ?? id} (${id})`,
      `- State: ${state.get(id) ?? "unknown"}; status ${task.status ?? "none"}; owner ${taskAuthority(task)}`,
      `- Plan: ${plan ? `${plan.title || plan.id} (${plan.id}, ${plan.state || "draft"})` : spec ? `spec ${spec}` : "none"}`,
      ...(epic ? [`- Epic: ${epic.title}`] : []),
      ...(task.phase ? [`- Phase: ${task.phase.title}`] : []),
      ...(waits.length ? [`- Waits on: ${waits.join(", ")}`] : []),
      ...(task.decision ? [`- Open decision: ${task.decision}`] : []),
      ...(issue?.url ? [`- Issue: ${issue.url}`] : []),
      ...(history.length
        ? [
            "- History, newest first:",
            ...history.map((entry) => `  - ${entry.at} ${entry.text}`),
          ]
        : ["- History: nothing recorded."]),
    ];
  };
  if (keys.length) {
    lines.push(
      `## ${keys.length === 1 ? "The item" : `${keys.length} items`} that need me`,
      "",
    );
    keys.forEach((key, n) => {
      const item = conflicts.find((candidate) => sameItem(candidate, key));
      lines.push(
        `### ${n + 1}. ${item ? item.title : `${key.kind} on ${key.taskId ?? "the workspace"}`}`,
      );
      if (!item) {
        lines.push("- This item is no longer open.", "");
        return;
      }
      lines.push(
        `- Kind: ${item.kind}${item.field ? ` (field ${item.field})` : ""}${item.reason ? ` (${item.reason})` : ""}`,
        `- Why: ${item.detail}`,
      );
      if (item.openedAt) lines.push(`- Opened: ${item.openedAt}`);
      if (item.taskId) lines.push(...taskLines(item.taskId));
      const tasks: { id: string; title: string; status?: string }[] =
        Array.isArray(item.tasks) ? item.tasks : [];
      if (tasks.length)
        lines.push(
          "- Tasks:",
          ...tasks
            .slice(0, CONTEXT_TASKS)
            .map(
              (task) =>
                `  - ${task.id} ${task.title} (${task.status ?? "no status"})`,
            ),
        );
      lines.push("");
    });
  }
  for (const id of taskIds)
    lines.push(`## Task ${id}`, "", ...taskLines(id), "");
  const ask =
    "Explain why each item below needs me and what each choice would do, then recommend one. Do not change anything, settle anything or start any session until I say which.";
  return {
    message: [`Context from the Avoozl page.`, ask, "", ...lines]
      .join("\n")
      .trim(),
  };
}
