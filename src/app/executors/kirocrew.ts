import { recordActivity } from "../store/activity-log.ts";
import { fail, type Store } from "../store/store.ts";
import {
  startRequest,
  takeSessionRequest,
  releaseSessionRequest,
  markStartOpening,
  completeSessionRequest,
  type RequestRow,
  type SessionRequest,
} from "../sessions/session-requests.ts";
import { gatewayClient } from "./kirocrew/gateway-client.ts";
// Sidebar position and project inheritance belong to this executor alone.

// Where a Kiro Crew session opens: its sidebar folder, whether it inherits
// the folder's project directory, and its agent and mode.
export interface KirocrewConfiguration {
  folder: string;
  project?: boolean;
  agent?: string;
  mode?: string;
}
// What one Kiro Crew slot read answers, as far as these readers look.
interface SlotBody {
  running?: unknown;
  queue?: unknown;
  served_model?: unknown;
  model?: unknown;
  model_withheld?: unknown;
  messages?: unknown;
  cursor?: unknown;
  turns?: unknown;
}
type Gateway = NonNullable<ReturnType<typeof gatewayClient>>;
// Who asks for a session request: a chat or cron session, or MCP.
type Asker = {
  caller?: { sessionKey?: string; slot?: string } | null;
  mcp?: boolean;
};

const sidebarPath = (repository: unknown) =>
  repository ? `Avoozl/${String(repository)}` : "";

export function kirocrewSession(
  repository: string | null | undefined,
  settings: object = {},
) {
  const folder = "folder" in settings ? settings.folder : undefined;
  return {
    folder: (typeof folder === "string" && folder) || sidebarPath(repository),
  };
}

export function kirocrewDetachedSession(repository: string | null = null) {
  return { ...kirocrewSession(repository), project: false };
}

// Every lane chat of a workspace sits in one sidebar folder, with no project directory: each brief names its worktree.
export const kirocrewLaneSession = (workspace: string | null | undefined) => ({
  folder: sidebarPath(workspace),
  project: false,
});

export function kirocrewSessionSettings<T>(
  value: { folder?: unknown },
  label: string,
  validateName: (
    value: unknown,
    label: string,
    options: { optional: boolean },
  ) => T,
) {
  return {
    folder: validateName(value.folder, `${label}.folder`, { optional: true }),
  };
}

const unset = (reading: unknown, folder: string) =>
  reading !== null &&
  typeof reading === "object" &&
  Object.entries(reading).some(
    ([key, value]) => key === folder && value === false,
  );

// Keep the dispatch order. A dispatch whose chat folder has no project
// directory waits and produces one owner notice per folder.
export function kirocrewDispatches(
  store: Store,
  dispatches: SessionRequest[],
  reading: unknown,
) {
  const pending = new Set<string>();
  for (let i = dispatches.length - 1; i >= 0; i--) {
    const dispatch = dispatches[i];
    if (dispatch.executor !== "kirocrew") continue;
    const configuration = kirocrewConfiguration(store, dispatch);
    if (
      configuration.project === false ||
      !unset(reading, configuration.folder)
    )
      continue;
    pending.add(configuration.folder);
    dispatches.splice(i, 1);
  }
  return [...pending].map((folder) => {
    const id = folder.split("/").pop(),
      checkout = store.get<{ id: string; root?: string }>(
        "repositories",
        id ?? "",
      )?.root;
    return {
      channel: "decision",
      title: `Set the project directory of chat folder ${folder.replaceAll("/", " › ")}`,
      text: `Avoozl has work ready for ${id}, but its chat folder ${folder.replaceAll("/", " › ")} has no project directory, so no chat opens there. Only a person can set it.`,
      resume: `In the Kiro Crew sidebar, open the folder's settings and set its project directory${checkout ? ` to ${checkout}` : " to the checkout"}. The next tick starts the work.`,
    };
  });
}

// The status of one slot from its GET /api/chat/slots/<slot> body.
export function slotStatus(body: SlotBody | null | undefined) {
  if (body?.running === true) return "working";
  if (Array.isArray(body?.queue) && body.queue.length) return "queued";
  return "idle";
}

// What a slot read says about the session's model, in the tick's `served`
// shape, or null when Kiro Crew names no served model. The slot carries the
// pinned model, the model the live session resolved to, and whether the pin
// was withheld; it has no mid-session change flag.
export function slotServed(body: SlotBody | null | undefined) {
  const model = body?.served_model;
  if (typeof model !== "string" || !model.trim()) return null;
  return {
    requested:
      typeof body?.model === "string" && body.model ? body.model : null,
    model,
    withheld: body?.model_withheld === true,
    changed: false,
  };
}

// A function that reads one slot's status, or null without a gateway client.
// It throws on any answer but 200 and 404, so an unreadable session keeps its
// last status rather than reading as gone. A read that names the served
// model returns {status, served}; otherwise the status alone.
export function gatewaySlotReader(env = process.env, request = fetch) {
  const client = gatewayClient(env, request);
  if (!client) return null;
  return async (slot: string) => {
    const response = await client.call(
      `/api/chat/slots/${encodeURIComponent(slot)}?limit=1`,
      { method: "GET" },
    );
    if (response.status === 404) return "gone";
    if (!response.ok)
      throw Error(`Kiro Crew refused the session read (${response.status}).`);
    // The gateway's JSON reply.
    const body = (await response.json()) as SlotBody | null,
      status = slotStatus(body),
      served =
        slotServed(body) ??
        (status === "idle" ? await usageServed(client, slot) : null);
    return served ? { status, served } : status;
  };
}

// Kiro Crew 0.12.2.4's one-slot read names no model; the app's own usage rows
// do, one per finished turn. The last row is the model that ran last.
async function usageServed(client: Gateway, slot: string) {
  const response = await client.call(
    `/api/usage/turns?slot=${encodeURIComponent(slot)}&days=30`,
    { method: "GET" },
  );
  if (!response.ok) return null;
  // The gateway's JSON reply.
  const reply = (await response.json()) as SlotBody | null,
    turns = reply?.turns,
    model = Array.isArray(turns) ? turns.at(-1)?.model : null;
  return typeof model === "string" && model.trim()
    ? { requested: null, model, withheld: false, changed: false }
    : null;
}

// Stop one session's turn for Stop all agents (R64.12): Kiro Crew's own
// session stop, on the app token. The app manifest grants
// /api/chat/slots/avoozl_* and Avoozl_*; any refusal throws, and the caller
// names it.
export function gatewaySessionStopper(env = process.env, request = fetch) {
  const client = gatewayClient(env, request);
  if (!client) return null;
  return async (slot: string) => {
    const response = await client.call(
      `/api/chat/slots/${encodeURIComponent(slot)}/stop`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
    );
    if (!response.ok)
      throw Error(`Kiro Crew refused the session stop (${response.status}).`);
  };
}

// Tool rows for timing (§4.11, F90, F91): the same per-slot read with the
// incremental cursor, so each read returns only rows from the last one on.
// Kiro Crew stores a tool call as a row with role "tool", its start `ts`, and
// `meta` {tool_call_id, kind, input}. Only `kind`, the command's first words
// and `ts` are kept (flow.mjs ingestToolRows). Inferred until a live read
// settles the row shape for app-owned slots (task 12.2's receipt).
export function gatewaySlotRows(env = process.env, request = fetch) {
  const client = gatewayClient(env, request);
  if (!client) return null;
  // The cursor is the one this reader returned last time, kept as stored.
  return async (slot: string, cursor: unknown = null) => {
    const query = new URLSearchParams({ limit: "200", cursor: "1" });
    const at: Record<string, unknown> =
      cursor && typeof cursor === "object"
        ? Object.fromEntries(Object.entries(cursor))
        : {};
    if (at.from !== undefined && at.since !== undefined && at.digest)
      for (const key of ["from", "since", "digest"])
        query.set(key, String(at[key]));
    const response = await client.call(
      `/api/chat/slots/${encodeURIComponent(slot)}?${query}`,
      { method: "GET" },
    );
    if (response.status === 404) return { rows: [], cursor: null, gone: true };
    if (!response.ok)
      throw Error(`Kiro Crew refused the session read (${response.status}).`);
    // The gateway's JSON reply.
    const body = (await response.json()) as SlotBody | null;
    return {
      rows: Array.isArray(body?.messages) ? body.messages : [],
      cursor:
        body?.cursor && typeof body.cursor === "object" ? body.cursor : null,
    };
  };
}

// Per-turn token and credit rows of one session the app opened, for the
// telemetry points (otel-export §D4): GET /api/usage/turns?slot=<slot>&days=30,
// granted in app.json. Kiro Crew returns only rows stamped with this app.
export function gatewayUsageTurns(env = process.env, request = fetch) {
  const client = gatewayClient(env, request);
  if (!client) return null;
  return async (slot: string) => {
    const response = await client.call(
      `/api/usage/turns?slot=${encodeURIComponent(slot)}&days=30`,
      { method: "GET" },
    );
    if (!response.ok)
      throw Error(`Kiro Crew refused the usage read (${response.status}).`);
    // The gateway's JSON reply.
    const body = (await response.json()) as SlotBody | null;
    return Array.isArray(body?.turns) ? body.turns : [];
  };
}

// Provider selection is kept outside neutral request objects and durable rows.
const prepared = new WeakMap<Store, Map<string, KirocrewConfiguration>>();
const privateKey = (id: string) => `executor.kirocrew.${id}`;
const selections = (store: Store) => {
  let found = prepared.get(store);
  if (!found) prepared.set(store, (found = new Map()));
  return found;
};
const ROLE_AGENTS: Record<string, string> = {
  worker: "kirocrew-worker",
  responder: "avoozl-responder",
  "check-decide": "avoozl-check-decide",
  retro: "avoozl-retro",
};

export function kirocrewRequest(
  store: Store,
  legacy: {
    folder?: string;
    project?: boolean;
    agent?: string;
    mode?: string;
    [key: string]: unknown;
  },
) {
  const { folder, project, agent, mode, ...portable } = legacy;
  // The caller names the executor (NK1.2: a role's settings choose it, so
  // nothing here may default a request to `kirocrew`).
  if (!portable.executor)
    fail(
      `The ${String(portable.role ?? "worker")} request names no executor.`,
      500,
    );
  const request = startRequest(portable);
  if (request.executor === "kirocrew")
    selections(store).set(request.id, {
      folder: folder ?? "",
      ...(project === undefined ? {} : { project }),
      agent: agent ?? ROLE_AGENTS[request.role ?? ""] ?? "",
      ...(mode ? { mode } : {}),
    });
  return request;
}

export function kirocrewConfiguration(
  store: Store,
  request: Partial<SessionRequest>,
): KirocrewConfiguration {
  const id = String(request.id ?? "");
  const queued = store.get<RequestRow>("session_requests", id),
    active =
      queued?.kind === "start" &&
      ["claimed", "bound"].includes(queued.state ?? "")
        ? queued.request
        : request,
    configuration = selections(store).get(id) ??
      store.getMeta<KirocrewConfiguration>(privateKey(id)) ?? {
        folder:
          active.worktree && active.repository
            ? sidebarPath(active.repository)
            : "",
        ...(active.worktree && active.repository ? {} : { project: false }),
        agent: ROLE_AGENTS[active.role ?? ""] ?? "",
      };
  return configuration;
}

export function persistKirocrewConfiguration(
  store: Store,
  request: SessionRequest,
) {
  if (request.executor !== "kirocrew") return;
  const current = store.get<RequestRow>("session_requests", request.id);
  if (
    current?.kind === "start" &&
    ["claimed", "bound"].includes(current.state ?? "")
  ) {
    selections(store).delete(request.id);
    return;
  }
  const configuration = kirocrewConfiguration(store, request),
    key = privateKey(request.id);
  if (JSON.stringify(store.getMeta(key)) !== JSON.stringify(configuration))
    store.setMeta(key, configuration);
  selections(store).delete(request.id);
}

export const kirocrewConsumer = (context: Asker = {}) =>
  context.caller?.sessionKey ?? context.caller?.slot ?? "local-executor";
function nativeConsumer(context: Asker) {
  const consumer = kirocrewConsumer(context);
  if (context.mcp && !consumer.startsWith("cron:"))
    fail("Only the native executor cron may consume session requests.", 403);
  return consumer;
}

export function takeKirocrewRequest(
  store: Store,
  input: Record<string, unknown>,
  context: Asker = {},
  eligible?: NonNullable<Parameters<typeof takeSessionRequest>[2]>["eligible"],
) {
  // Request input: takeSessionRequest compares each field it reads.
  const taken = takeSessionRequest(store, input as { id: string }, {
    executor: "kirocrew",
    consumer: nativeConsumer(context),
    eligible,
  });
  if (taken)
    return {
      ...taken,
      configuration: kirocrewConfiguration(store, taken.request),
    };
  // A refused take is never silent: the cron names it in its run, and
  // Activity keeps it with the request.
  const refused = takeRefusal(store, input);
  try {
    recordActivity(store, {
      source: "tick",
      actor: "avoozl",
      kind: "session.take.refused",
      summary: `Kiro Crew did not open ${refused.id}: ${refused.reason}`,
      key: `session.take.refused:${refused.id}:${refused.reason}`,
    });
  } catch {
    // Activity is advisory; the refusal still goes back to the cron.
  }
  return { refused };
}

// Why a take of `input` found nothing to open.
function takeRefusal(store: Store, input: Record<string, unknown>) {
  const id = String(input.id ?? ""),
    row = store.get<{
      executor?: string;
      state?: string;
      version?: string;
      reason?: string;
    }>("session_requests", id);
  const reason = !row
    ? "no such request"
    : row.executor !== "kirocrew"
      ? `it is for the ${row.executor} executor`
      : row.state === "canceled"
        ? `canceled: ${row.reason ?? "no reason"}`
        : row.state !== "pending"
          ? `it is already ${row.state}`
          : row.version !== input.version
            ? "it changed after the tick released it"
            : "unknown";
  return { id, reason };
}
export function releaseKirocrewRequest(
  store: Store,
  input: Record<string, unknown>,
  context: Asker = {},
) {
  // Request input: the claim check compares each field it reads.
  return releaseSessionRequest(
    store,
    input as Parameters<typeof releaseSessionRequest>[1],
    {
      executor: "kirocrew",
      consumer: nativeConsumer(context),
    },
  );
}
// The cron's mark, before it opens anything for a claimed start: an
// acknowledgement lost after this is asked about, never opened twice.
export function openingKirocrewRequest(
  store: Store,
  input: Record<string, unknown>,
  context: Asker = {},
) {
  // Request input: the claim check compares each field it reads.
  return markStartOpening(
    store,
    input as Parameters<typeof markStartOpening>[1],
    {
      executor: "kirocrew",
      consumer: nativeConsumer(context),
    },
  );
}
export function completeKirocrewRequest(
  store: Store,
  input: Record<string, unknown>,
  context: Asker = {},
) {
  // Request input: the claim check compares each field it reads.
  return completeSessionRequest(
    store,
    input as Parameters<typeof completeSessionRequest>[1],
    {
      executor: "kirocrew",
      consumer: nativeConsumer(context),
    },
  );
}
export function kirocrewExplicitSession(store: Store, request: SessionRequest) {
  const old = store.getMeta<{ agent?: string }>(
    `executor.kirocrew.intent.${request.id}`,
  );
  return {
    agent:
      old?.agent ??
      (typeof request.agent === "string" ? request.agent : undefined) ??
      ROLE_AGENTS[request.role ?? ""] ??
      "",
  };
}
export function saveKirocrewIntent(
  store: Store,
  id: string,
  input: { agent?: unknown },
) {
  if (
    typeof input.agent !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.agent)
  )
    fail("Choose an agent name of letters, digits, '.', '_', ':', or '-'.");
  const before = store.getMeta<{ agent?: string }>(
    `executor.kirocrew.intent.${id}`,
  );
  if (before && before.agent !== input.agent)
    fail("This task already requests a session on another agent.", 409);
  if (!before)
    store.setMeta(`executor.kirocrew.intent.${id}`, { agent: input.agent });
  return { agent: input.agent };
}
