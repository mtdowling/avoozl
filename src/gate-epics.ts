import {
  isMainThread,
  MessageChannel,
  receiveMessageOnPort,
  Worker,
  workerData,
  type MessagePort,
} from "node:worker_threads";
import type { UpdateCandidate } from "./branch-updates.ts";
import type { Epic } from "./gate.ts";
import { GitHub } from "./github.ts";
import { runPass } from "./pass.ts";
import type { Policy } from "./policy.ts";
import { loadApproved } from "./source.ts";
import { Ledger } from "./state.ts";

export interface Tracker {
  root: string;
  repo: string;
  p: Policy;
  /** A snapshot, so each read answers once a run. */
  hub: GitHub;
  /** UL1.3, §D3: one time for every epic pass of a run. */
  now?: string;
}

/** GP1.1, D1: one read-only pass over epic `name`, with the state it read. */
function readEpic(name: string, t: Tracker, updates: boolean): Epic {
  const { root, repo, p, hub } = t,
    found: UpdateCandidate[] = [];
  const report = runPass(
    {
      ...loadApproved(root, repo, p, name, hub),
      repo,
      hub,
      policy: p,
      ledger: new Ledger(hub, repo, name),
      login: hub.login(),
      now: t.now ?? new Date().toISOString(),
      onUpdateCandidate: updates ? (c) => found.push(c) : undefined,
    },
    false,
  );
  return {
    report,
    state: new Ledger(hub, repo, name).read().state,
    updates: found,
  };
}

interface Job {
  name: string;
  root: string;
  repo: string;
  p: Policy;
  clone?: GitHub["clone"];
  login: string;
  answers: [string, unknown][];
  updates: boolean;
  now: string;
}
type Reply = { epic: Epic; answers: [string, unknown][] } | { error: string };

/**
 * Reads each epic in its own worker thread, side by side, each starting
 * from what the snapshot already holds, and blocks until all finish. A
 * pass with diagnostics fails the run.
 */
export function readEpics(names: string[], run: Tracker, updates: boolean) {
  const jobs = epicJobs(names, run, updates),
    epics =
      jobs.length < 2
        ? jobs.map((j) => readEpic(j.name, { ...run, now: j.now }, updates))
        : inWorkers(jobs, run);
  if (epics.some((e) => e.report.diagnostics.length)) process.exitCode = 1;
  return epics;
}
/**
 * What each epic's pass gets. UL1.2: an unset `lineAt` ranks as one time
 * in every epic of the run, so a tie falls to the PR number, not to which
 * epic's thread started first.
 */
export function epicJobs(names: string[], t: Tracker, updates: boolean) {
  const now = t.now ?? new Date().toISOString(),
    one = names.length < 2,
    login = one ? "" : t.hub.login(),
    answers = one ? [] : t.hub.answers();
  return names.map(
    (name): Job => ({
      name,
      root: t.root,
      repo: t.repo,
      p: t.p,
      clone: t.hub.clone,
      login,
      answers,
      updates,
      now,
    }),
  );
}
function inWorkers(jobs: Job[], t: Tracker) {
  const done = new Int32Array(new SharedArrayBuffer(4)),
    file = new URL(
      `./gate-epics${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`,
      import.meta.url,
    );
  const ports = jobs.map((job) => {
    const { port1, port2 } = new MessageChannel();
    new Worker(file, {
      workerData: { gateEpic: job, done, port: port2 },
      transferList: [port2],
    }).unref();
    return port1;
  });
  const deadline = Date.now() + 5 * 60000;
  for (let n; (n = Atomics.load(done, 0)) < jobs.length; )
    if (Atomics.wait(done, 0, n, deadline - Date.now()) === "timed-out")
      throw Error("An epic's read-only pass did not finish in 5 minutes.");
  return ports.map((port) => {
    const reply = receiveMessageOnPort(port)?.message as Reply | undefined;
    if (!reply) throw Error("An epic's read-only pass sent no result.");
    if ("error" in reply) throw Error(reply.error);
    t.hub.remember(reply.answers);
    return reply.epic;
  });
}

if (!isMainThread && workerData?.gateEpic) {
  const {
    gateEpic: job,
    done,
    port,
  } = workerData as {
    gateEpic: Job;
    done: Int32Array;
    port: MessagePort;
  };
  let reply: Reply;
  try {
    // This thread has its own copy of the environment.
    process.env.AVOOZL_LOGIN = job.login;
    const hub = new GitHub().snapshot();
    hub.remember(job.answers);
    hub.clone = job.clone;
    hub.gateApp = job.p.gateApp;
    hub.labels = job.p.labels;
    const epic = readEpic(job.name, { ...job, hub }, job.updates);
    reply = { epic, answers: hub.answers() };
  } catch (e) {
    reply = { error: e instanceof Error ? e.message : String(e) };
  }
  port.postMessage(reply);
  Atomics.add(done, 0, 1);
  Atomics.notify(done, 0);
}
