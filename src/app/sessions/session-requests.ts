// Durable, executor-neutral starts and messages. A start claim that never
// binds a session goes back to pending after CLAIM_EXPIRY_MS
// (expireStuckStarts); a send claim never expires by age.
import { createHash, randomUUID } from "node:crypto";
import { canonical, fail, type Store } from "../store/store.ts";
import { recordActivity } from "../store/activity-log.ts";

// Opening a session takes seconds; a start claimed this long ago that bound
// nothing lost its acknowledgement (a restart, a dropped call).
export const CLAIM_EXPIRY_MS = 10 * 60_000;
// A start whose session may have opened is asked about again this often,
// and shows in Needs you after this many checks no host answered.
export const RECHECK_MS = 5 * 60_000;
export const RECHECKS = 6;

// A start or send as the executor reads it.
export type SessionRequest = {
  id: string;
  executor: string;
  role?: string;
  task?: string;
  attempt?: number;
  title?: string | null;
  commit?: string | null;
  model?: string | null;
  worktree?: string | null;
  permissionClass?: string;
  context?: unknown;
  slot?: string;
  sessionId?: string;
  text?: string;
  brief?: string;
  [key: string]: unknown;
};
// One queued `session_requests` row.
export type RequestRow = {
  id: string;
  kind?: string;
  executor?: string;
  source?: string;
  approval?: { planId: string; hash?: string } | null;
  state?: string;
  version?: string;
  request: SessionRequest;
  requestedAt?: string;
  intent?: unknown;
  claim?: { token: string; consumer: string; claimedAt: string };
  reason?: string;
  // How many times a claim on this start expired unbound.
  expired?: number;
  // The host's mark, made before it opens anything: the open began, in
  // this slot when the host knew it.
  opening?: { at: string; slot?: string | null };
  // A start whose acknowledgement was lost while its session may be open:
  // since when, how many checks went unanswered, and when the next is due.
  unconfirmed?: { since: string; checks: number; checkAt: string };
  slot?: string;
  completedAt?: string;
  [key: string]: unknown;
};
// The server-owned executor and consumer a claim belongs to.
type Owner = { executor?: string; consumer?: string };

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const entity = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, name: string) => {
  if (typeof value !== "string" || !value.trim())
    fail(`${name} must be a nonempty string.`, 422);
  return value;
};
export function startRequest(input: unknown): SessionRequest {
  if (!entity(input)) return fail("A session request must be an object.", 422);
  for (const field of ["folder", "project", "agent", "agentFile", "mode"])
    if (Object.hasOwn(input, field))
      fail(`Session requests cannot carry ${field}.`, 422);
  const executor = text(input.executor, "executor"),
    role = text(input.role ?? "worker", "role"),
    task = text(input.task, "task"),
    permissionClass =
      input.permissionClass ?? (role === "worker" ? "write" : "read");
  if (!["read", "write"].includes(permissionClass as string))
    fail("permissionClass must be read or write.", 422);
  for (const field of ["worktree", "model", "harness"])
    if (input[field] != null) text(input[field], field);
  if (
    input.attempt !== undefined &&
    (!Number.isSafeInteger(input.attempt) || (input.attempt as number) < 1)
  )
    fail("attempt must be a positive integer.", 422);
  if (
    input.context !== undefined &&
    (!entity(input.context) || JSON.stringify(input.context).length > 8192)
  )
    fail("context must be a bounded object.", 422);
  if (typeof input.brief !== "string") fail("brief must be a string.", 422);
  const { version, operation, ...portable } = input;
  const request: SessionRequest = {
    ...portable,
    id: portable.id as string,
    executor,
    role,
    task,
    worktree: (input.worktree ?? input.checkout ?? null) as string | null,
    permissionClass: permissionClass as string,
  };
  if (!request.id)
    request.id = `start:${digest([executor, task, role, input.attempt ?? 1, input.title ?? null, input.commit ?? null])}`;
  return request;
}

const view = (row: RequestRow) => ({
  ...row.request,
  operation: row.kind,
  id: row.id,
  version: row.version,
});
const queued = (store: Store) =>
  store
    .list<RequestRow>("session_requests")
    .filter((row) => ["start", "send"].includes(String(row.kind)));
const hasStartBinding = (store: Store, request: SessionRequest) =>
  store
    .list<{ id: string; taskId?: string; role?: string; attempt?: number }>(
      "session_bindings",
    )
    .some(
      (binding) =>
        binding.taskId === request.task &&
        binding.role === request.role &&
        (binding.attempt ?? 1) === (request.attempt ?? 1),
    );
export function pendingSessionRequests(
  store: Store,
  executor?: string,
  preferred: { id: string }[] = [],
) {
  const order = new Map(preferred.map((request, index) => [request.id, index]));
  return queued(store)
    .filter(
      (row) =>
        (executor === undefined || row.executor === executor) &&
        row.state === "pending",
    )
    .filter(
      (row) => row.kind !== "start" || !hasStartBinding(store, row.request),
    )
    .sort(
      (a, b) =>
        (order.get(a.id) ?? preferred.length) -
        (order.get(b.id) ?? preferred.length),
    )
    .map(view);
}

export function enqueueSessionRequests(
  store: Store,
  {
    starts = [],
    sends = [],
  }: { starts?: unknown[]; sends?: Record<string, unknown>[] } = {},
  { source = "tick" } = {},
) {
  return store.transaction(() => {
    const save = (request: SessionRequest, kind: "start" | "send") => {
      const task =
        kind === "start" && request.role === "worker"
          ? store.read().tasks.find((task) => task.id === request.task)
          : null;
      const plan = task?.planId
        ? store.get<{ id: string; hash?: string }>("plans", task.planId)
        : null;
      const approval = plan ? { planId: plan.id, hash: plan.hash } : null;
      const version = digest({ request, approval }),
        current = store.get<RequestRow>("session_requests", request.id);
      if (
        current &&
        current.kind &&
        current.kind !== kind &&
        current.kind !== "intent"
      )
        fail("A request ID cannot change kind.", 409);
      if (current?.executor && current.executor !== request.executor)
        fail("A request ID cannot change executor.", 409);
      if (
        current?.kind === "start" &&
        kind === "start" &&
        ["task", "role", "attempt"].some(
          (field) =>
            (current.request[field] ?? (field === "attempt" ? 1 : null)) !==
            (request[field] ?? (field === "attempt" ? 1 : null)),
        )
      )
        fail("A start request ID cannot change target.", 409);
      if (
        current &&
        ["claimed", "unconfirmed", "bound", "sent", "refused"].includes(
          String(current.state),
        )
      )
        return view(current);
      const intent =
        current?.intent ??
        (current && !["start", "send"].includes(String(current.kind))
          ? current
          : null);
      const row: RequestRow = {
        ...(intent ? { intent } : {}),
        id: request.id,
        kind,
        executor: request.executor,
        source,
        ...(approval ? { approval } : {}),
        state: "pending",
        version,
        request,
        requestedAt: current?.requestedAt ?? new Date().toISOString(),
      };
      if (
        !current ||
        current.version !== version ||
        current.state !== "pending"
      )
        store.put("session_requests", row);
      return view(current?.version === version ? current : row);
    };
    return {
      starts: starts.map((request) => save(startRequest(request), "start")),
      sends: sends.map((input) => {
        const request: SessionRequest = {
          ...input,
          id: input.id as string,
          executor: text(input.executor, "executor"),
        };
        text(request.slot ?? request.sessionId, "sessionId");
        if (typeof request.text !== "string")
          fail("text must be a string.", 422);
        request.id ??= `send:${randomUUID()}`;
        return save(request, "send");
      }),
    };
  });
}

const note = (store: Store, kind: string, summary: string, key: string) => {
  try {
    recordActivity(store, {
      source: "tick",
      actor: "avoozl",
      kind,
      summary,
      key,
    });
  } catch {
    // Activity is advisory; the request's state is saved either way.
  }
};

// A start claimed over CLAIM_EXPIRY_MS ago that bound no session lost its
// acknowledgement. A start whose session is bound after all is marked bound.
// A Kiro Crew start with no opening mark never began to open (the cron marks
// each one first), so it goes back to pending for the next consumer. Any
// other start may have opened: it becomes unconfirmed and keeps its claim
// and attempt, so no second session opens while the first may still report,
// until its host answers (answerUnconfirmed). Returns the IDs put back.
export function expireStuckStarts(store: Store, now = Date.now()) {
  if (store.readOnly) return [];
  const back: string[] = [];
  store.transaction(() => {
    for (const row of queued(store)) {
      if (row.kind !== "start" || row.state !== "claimed" || !row.claim)
        continue;
      const since = Date.parse(row.claim.claimedAt);
      if (!(now - since > CLAIM_EXPIRY_MS)) continue;
      const { claim, ...rest } = row;
      if (hasStartBinding(store, row.request)) {
        store.put("session_requests", { ...rest, state: "bound" });
        continue;
      }
      const { task, role } = row.request;
      if (row.executor !== "kirocrew" || row.opening) {
        store.put("session_requests", {
          ...row,
          state: "unconfirmed",
          unconfirmed: {
            since: new Date(now).toISOString(),
            checks: 0,
            checkAt: new Date(now + RECHECK_MS).toISOString(),
          },
          reason: `${claim.consumer} claimed it at ${claim.claimedAt}${row.opening ? ` and began opening it at ${row.opening.at}` : ""}, and Avoozl never got its acknowledgement`,
        });
        note(
          store,
          "start.unconfirmed",
          `Avoozl lost the acknowledgement of the ${role} session of ${task} and asks its host what happened.`,
          `start.unconfirmed:${row.id}:${claim.claimedAt}`,
        );
        continue;
      }
      const expired = (row.expired ?? 0) + 1,
        reason = `${claim.consumer} claimed it at ${claim.claimedAt} and opened no session`;
      store.put("session_requests", {
        ...rest,
        state: "pending",
        expired,
        reason,
      });
      back.push(row.id);
      note(
        store,
        "start.expired",
        `Avoozl asked again for the ${role} session of ${task}: ${reason}.`,
        `start.expired:${row.id}:${expired}`,
      );
    }
  });
  return back;
}

// The host's mark that it is about to open the claimed start `input.id`,
// in `slot` when it knows it. Made before anything opens.
export function markStartOpening(
  store: Store,
  input: ClaimInput & { slot?: unknown },
  owner: Owner,
) {
  return store.transaction(() => {
    const row = ownedSessionRequest(store, input, owner);
    if (row.kind !== "start") fail("Only a start opens.", 409);
    const slot =
      typeof input.slot === "string" && input.slot ? input.slot : null;
    store.put("session_requests", {
      ...row,
      opening: { at: new Date().toISOString(), slot },
    });
    return { opening: true };
  });
}

// The unconfirmed starts, oldest first; for one executor when named.
export const unconfirmedStarts = (store: Store, executor?: string) =>
  queued(store)
    .filter(
      (row) =>
        row.kind === "start" &&
        row.state === "unconfirmed" &&
        (executor === undefined || row.executor === executor),
    )
    .sort((a, b) =>
      String(a.unconfirmed?.since).localeCompare(String(b.unconfirmed?.since)),
    );

// The unconfirmed start of one attempt of a task's role, or null.
export const unconfirmedStart = (
  store: Store,
  { task, role, attempt }: { task: string; role: string; attempt: number },
) =>
  unconfirmedStarts(store).find(
    (row) =>
      row.request.task === task &&
      row.request.role === role &&
      (row.request.attempt ?? 1) === attempt,
  ) ?? null;

// A host's answer for an unconfirmed start. `opened`: the session is open,
// so the start is claimed again under its own claim and the caller binds
// it with the returned token. `never`: the host confirms nothing opened, so
// the start goes back to pending. Null when the start is not unconfirmed.
export function answerUnconfirmed(
  store: Store,
  id: string,
  answer: "opened" | "never",
  why: string,
) {
  return store.transaction(() => {
    const row = store.get<RequestRow>("session_requests", id);
    if (row?.kind !== "start" || row.state !== "unconfirmed" || !row.claim)
      return null;
    const { task, role } = row.request;
    const { unconfirmed, opening, claim, ...rest } = row;
    if (answer === "never") {
      store.put("session_requests", { ...rest, state: "pending", reason: why });
      note(
        store,
        "start.retried",
        `Avoozl asked again for the ${role} session of ${task}: ${why}.`,
        `start.retried:${id}:${claim.claimedAt}`,
      );
      return { retried: true as const };
    }
    const again = { ...claim, claimedAt: new Date().toISOString() };
    store.put("session_requests", {
      ...rest,
      ...(opening ? { opening } : {}),
      state: "claimed",
      claim: again,
    });
    note(
      store,
      "start.reconnected",
      `Avoozl found the ${role} session of ${task} whose acknowledgement it lost: ${why}.`,
      `start.reconnected:${id}:${claim.claimedAt}`,
    );
    return { request: view(row), claimToken: again.token, row };
  });
}

// Each unconfirmed start whose check is due and that no host answered:
// count the check and schedule the next. Returns the starts that just ran
// out of checks, for a notice; they stay unconfirmed, and in Needs you.
export function recheckUnconfirmed(store: Store, now = Date.now()) {
  if (store.readOnly) return [];
  const exhausted: RequestRow[] = [];
  store.transaction(() => {
    for (const row of unconfirmedStarts(store)) {
      if (hasStartBinding(store, row.request)) {
        const { claim, unconfirmed, ...rest } = row;
        store.put("session_requests", { ...rest, state: "bound" });
        continue;
      }
      const due = row.unconfirmed;
      if (!due || Date.parse(due.checkAt) > now) continue;
      const checks = due.checks + 1;
      store.put("session_requests", {
        ...row,
        unconfirmed: {
          ...due,
          checks,
          checkAt: new Date(now + RECHECK_MS).toISOString(),
        },
      });
      if (checks === RECHECKS) exhausted.push(row);
    }
  });
  return exhausted;
}

// The caller supplies a server-owned executor/consumer, never a request field.
export function takeSessionRequest(
  store: Store,
  input: { id: string; version?: string },
  {
    executor,
    consumer,
    eligible,
  }: Owner & {
    eligible?: (request: SessionRequest, row: RequestRow) => string | null;
  } = {},
) {
  return store.transaction(() => {
    const row = store.get<RequestRow>("session_requests", input.id);
    if (
      !row ||
      row.executor !== executor ||
      row.state !== "pending" ||
      row.version !== input.version
    )
      return null;
    if (row.kind === "start") {
      const request = row.request;
      if (hasStartBinding(store, request)) {
        store.put("session_requests", { ...row, state: "bound" });
        return null;
      }
      const hold = eligible?.(request, row);
      if (hold) {
        store.put("session_requests", {
          ...row,
          state: "canceled",
          reason: hold,
        });
        return null;
      }
    }
    const claim = {
      token: randomUUID(),
      consumer: text(consumer, "consumer"),
      claimedAt: new Date().toISOString(),
    };
    store.put("session_requests", { ...row, state: "claimed", claim });
    return { request: view(row), claimToken: claim.token };
  });
}

type ClaimInput = { id: string; claimToken?: string };

function ownedSessionRequest(
  store: Store,
  input: ClaimInput,
  { executor, consumer }: Owner = {},
  states = ["claimed"],
): RequestRow {
  const row = store.get<RequestRow>("session_requests", input.id);
  if (
    !row ||
    row.executor !== executor ||
    !states.includes(String(row.state)) ||
    !row.claim ||
    row.claim.token !== input.claimToken ||
    row.claim.consumer !== consumer
  )
    return fail("This executor consumer does not own the request claim.", 403);
  return row;
}

export function releaseSessionRequest(
  store: Store,
  input: ClaimInput & { reason?: string },
  owner: Owner,
) {
  return store.transaction(() => {
    const row = ownedSessionRequest(store, input, owner);
    // Only the adapter may report a definitive refusal before any open call.
    if (input.reason !== "before-open")
      fail("Only a refusal before opening may release a start claim.", 409);
    if (row.kind !== "start") fail("Only a start claim can be released.", 409);
    // Nothing opened, so an opening mark no longer stands.
    const { claim, opening, ...rest } = row;
    store.put("session_requests", { ...rest, state: "pending" });
    return { released: true };
  });
}

export function completeSessionRequest(
  store: Store,
  input: ClaimInput & { outcome?: string },
  owner: Owner,
) {
  return store.transaction(() => {
    const row = ownedSessionRequest(store, input, owner);
    if (
      row.kind !== "send" ||
      !["sent", "refused"].includes(String(input.outcome))
    )
      fail("Messages complete as sent or refused.", 422);
    store.put("session_requests", {
      ...row,
      state: input.outcome,
      completedAt: new Date().toISOString(),
    });
    return { completed: true };
  });
}

export function bindSessionRequest(
  store: Store,
  input: { requestId?: string; claimToken?: string; executor?: string },
  binding: {
    slot: string;
    taskId: string;
    role: string;
    attempt: number;
    model?: string;
    commit?: string;
    worktree?: string;
    permissionClass?: unknown;
    context?: unknown;
  },
  owner: Owner,
) {
  // A bind that arrives late, after its start turned unconfirmed, is the
  // acknowledgement Avoozl was waiting for.
  const { unconfirmed, ...row } = ownedSessionRequest(
    store,
    { id: String(input.requestId), claimToken: input.claimToken },
    owner,
    ["claimed", "unconfirmed"],
  );
  const request = row.request;
  if (
    row.kind !== "start" ||
    request.task !== binding.taskId ||
    request.role !== binding.role ||
    (request.attempt ?? 1) !== binding.attempt ||
    request.executor !== input.executor ||
    (request.model ?? null) !== (binding.model ?? null) ||
    (request.commit ?? null) !== (binding.commit ?? null) ||
    (request.worktree ?? null) !== (binding.worktree ?? null) ||
    request.permissionClass !== binding.permissionClass ||
    canonical(request.context ?? null) !== canonical(binding.context ?? null)
  )
    fail("The binding does not match its claimed session request.", 409);
  store.put("session_requests", {
    ...row,
    state: "bound",
    slot: binding.slot,
    completedAt: new Date().toISOString(),
  });
}
