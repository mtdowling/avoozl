// The report canary (COE N2). When the Kiro Crew version changes, one
// throwaway chat proves the report path still works before real work starts
// there again: it opens, reads the report line in its brief, runs `avoozl
// runner report ID done --role canary` from its folder, and Avoozl accepts
// the report. The cron sends the version it runs in; the first version seen
// is the baseline and runs none. While a canary runs, or after it failed, new
// Kiro Crew starts wait; `process` starts go on. A failed canary shows in
// Needs you, sends one notice, and runs again after RETRY_MINUTES. It tests
// the report path only, not Chrome or any other tool in the sandbox.
// shortcut: a `process` harness gets no canary; its changed definition
// already waits for a person's approval (harness.approve). Add one when a
// child role can run a canary.
import fs from "node:fs";
import path from "node:path";
import {
  kirocrewDetachedSession,
  kirocrewRequest,
} from "../executors/kirocrew.ts";
import {
  FINAL_STATUSES,
  listSessionBindings,
} from "../sessions/session-bindings.ts";
import type { Store } from "../store/store.ts";
import type { Notice } from "./notifications.ts";
import { cliCommand } from "../workers/report-command.ts";

export const CANARY_KIND = "canary-session";
export const CANARY_ROLE = "canary";
const SEEN = "canary.kirocrewVersion";
// The version each harness last passed at, or was first seen at.
const PASSED = "canary.passed";
const CANARY_MINUTES = 15;
const RETRY_MINUTES = 30;
const MINUTE = 60_000;
const KIROCREW = "kirocrew";

export interface CanaryReceipt {
  [key: string]: unknown;
  id: string;
  kind: string;
  harness: string;
  version: string;
  at: string;
  title: string;
  folder: string;
  passedAt?: string;
  failedAt?: string;
  cause?: string;
}

// The cron's word on the Kiro Crew version it runs in (cron-intents.ts).
export function recordKirocrewVersion(store: Store, version: unknown) {
  if (typeof version !== "string" || !/^[\w.+-]{1,64}$/.test(version)) return;
  if (store.getMeta(SEEN) !== version) store.setMeta(SEEN, version);
}

// Each harness with a canary and its version now.
function versions(store: Store) {
  const kirocrew = store.getMeta<string>(SEEN);
  return kirocrew ? { [KIROCREW]: kirocrew } : {};
}

const receipts = (store: Store) =>
  store
    .list<CanaryReceipt>("receipts")
    .filter((r) => r.kind === CANARY_KIND)
    .sort((a, b) => a.at.localeCompare(b.at));

// The harness a start request runs on, as the canary names it.
export const requestHarness = (request: { executor?: string }) =>
  request.executor === KIROCREW ? KIROCREW : null;

const brief = (receipt: CanaryReceipt, workspace: string | null) =>
  [
    `Avoozl report canary for Kiro Crew ${receipt.version}. Avoozl checks that a session can still report after this update. Do nothing else.`,
    `Run exactly this one command, from inside ${receipt.folder}:`,
    `${cliCommand()} runner report ${receipt.id} done --role canary${workspace ? ` --workspace ${JSON.stringify(workspace)}` : ""}`,
    "Then stop. Do not edit any file or run any other command.",
  ].join("\n");

function request(
  store: Store,
  receipt: CanaryReceipt,
  workspace: string | null,
) {
  return kirocrewRequest(store, {
    task: receipt.id,
    role: CANARY_ROLE,
    executor: KIROCREW,
    worktree: receipt.folder,
    attempt: 1,
    title: receipt.title,
    ...kirocrewDetachedSession(),
    brief: brief(receipt, workspace),
  });
}

function open(store: Store, harness: string, version: string, now: number) {
  const at = new Date(now).toISOString(),
    id = `canary:${harness}:${at.replace(/[-:.TZ]/g, "")}`,
    folder = path.join(
      path.dirname(path.resolve(store.filename)),
      "canary",
      id.replace(/[^\w.-]/g, "-"),
    );
  fs.mkdirSync(folder, { recursive: true });
  const receipt: CanaryReceipt = {
    id,
    kind: CANARY_KIND,
    harness,
    version,
    at,
    title: `avoozl:${id}`,
    folder,
  };
  store.put("receipts", receipt);
  return receipt;
}

const failedNotice = (r: CanaryReceipt): Notice => ({
  channel: "failure",
  title: `The report canary failed on ${r.harness}`,
  text: `${canaryCause(r)} New starts on ${r.harness} wait.`,
  resume: `Open the canary session to see what it did. Avoozl runs it again ${RETRY_MINUTES} minutes after it failed.`,
});

const canaryCause = (r: CanaryReceipt) =>
  `After ${r.harness} changed to ${r.version}, a session on it ${r.cause ?? "did not report"}.`;

// The tick's step: open a canary for each harness that changed, settle the
// running ones, and name the harnesses whose starts wait. Returns the start
// requests (repeated until each binds, as retros are), the notices and the
// held harnesses.
export function planCanaries(
  store: Store,
  {
    workspace = null,
    now = Date.now(),
  }: { workspace?: string | null; now?: number } = {},
) {
  const passed = store.getMeta<Record<string, string>>(PASSED) ?? {},
    all = receipts(store),
    dispatch: ReturnType<typeof request>[] = [],
    notify: Notice[] = [],
    held = new Set<string>();
  let baseline = false;
  for (const [harness, version] of Object.entries(versions(store))) {
    if (passed[harness] === undefined) {
      passed[harness] = version;
      baseline = true;
    }
    if (passed[harness] === version) continue;
    held.add(harness);
    let last = all.findLast(
      (r) => r.harness === harness && r.version === version,
    );
    if (
      !last ||
      (last.failedAt &&
        now - Date.parse(last.failedAt) >= RETRY_MINUTES * MINUTE)
    )
      last = open(store, harness, version, now);
    if (last.failedAt) continue;
    const binding = listSessionBindings(store).find(
      (b) => b.role === CANARY_ROLE && b.taskId === last.id,
    );
    const cause =
      binding &&
      (FINAL_STATUSES.has(String(binding.status)) || binding.status === "gone")
        ? `ended (${binding.status}) without a report Avoozl accepted`
        : now - Date.parse(last.at) >= CANARY_MINUTES * MINUTE
          ? `did not report within ${CANARY_MINUTES} minutes`
          : null;
    if (cause) {
      const failed = { ...last, failedAt: new Date(now).toISOString(), cause };
      store.put("receipts", failed);
      notify.push(failedNotice(failed));
    } else if (!binding) dispatch.push(request(store, last, workspace));
  }
  if (baseline) store.setMeta(PASSED, passed);
  // Harnesses whose newest canary failed, for the receipt.
  const failed = canaryNeedsYou(store).map((row) => row.harness);
  return { dispatch, notify, held, failed };
}

// A report Avoozl accepted from a canary session: its harness passes at the
// canary's version, and its starts go on.
export function passCanary(store: Store, id: string) {
  const receipt = store.get<CanaryReceipt>("receipts", id);
  if (receipt?.kind !== CANARY_KIND) return null;
  if (receipt.passedAt) return receipt;
  const passedAt = new Date().toISOString(),
    passed = store.getMeta<Record<string, string>>(PASSED) ?? {};
  store.transaction(() => {
    store.put("receipts", { ...receipt, passedAt });
    store.setMeta(PASSED, { ...passed, [receipt.harness]: receipt.version });
  });
  return { ...receipt, passedAt };
}

// A Kiro Crew canary's report: run from its folder, by its own session.
export function canaryReport(
  store: Store,
  id: unknown,
  cwd: string,
  inside: (root: string, cwd: string) => boolean,
) {
  const receipt =
    typeof id === "string" ? store.get<CanaryReceipt>("receipts", id) : null;
  const binding = listSessionBindings(store).find(
    (b) => b.role === CANARY_ROLE && b.taskId === id,
  );
  if (receipt?.kind !== CANARY_KIND || !binding)
    throw Object.assign(Error("No canary session has this id."), {
      status: 404,
    });
  if (!inside(receipt.folder, cwd))
    throw Object.assign(Error("Run the report from the canary's folder."), {
      status: 403,
    });
  store.put("session_bindings", {
    ...binding,
    report: { kind: "done", at: new Date().toISOString(), text: "canary" },
  });
  return passCanary(store, receipt.id);
}

// One Needs you row per harness whose newest canary failed and that has not
// passed since.
export function canaryNeedsYou(store: Store) {
  const passed = store.getMeta<Record<string, string>>(PASSED) ?? {},
    newest = new Map<string, CanaryReceipt>();
  for (const r of receipts(store)) newest.set(r.harness, r);
  return [...newest.values()]
    .filter((r) => r.failedAt && passed[r.harness] !== r.version)
    .map((r) => ({
      kind: "needs-human",
      reason: "canary-failed",
      harness: r.harness,
      id: `canary-failed:${r.harness}`,
      taskId: null,
      title: `The report canary failed on ${r.harness}`,
      detail: `${failedNotice(r).text} ${failedNotice(r).resume} It tests only that a session can report, not Chrome or other tools in the sandbox.`,
      openedAt: r.failedAt,
    }));
}
