import type {
  CheckRunRead,
  GitHub,
  JobRead,
  WorkflowRunRead,
} from "./github.ts";
import { GitHubHttpError } from "./github-api.ts";
import { minutes } from "./health.ts";
import { requiredChecks, type Policy } from "./policy.ts";
import type { Row } from "./pass.ts";
import type { Journal } from "./state.ts";
import { keptSamples } from "./queue-cap.ts";

/**
 * Where a slow required check spent its time on one commit. Advisory only:
 * a pass reports it and changes nothing because of it.
 */
export interface Delay {
  check: string;
  commit: string;
  /** The branch or merge queue ref the measured run built. */
  ref: string | null;
  kind:
    | "runner-wait"
    | "execution"
    | "rebuilt"
    | "repeated"
    | "unknown"
    | "missing"
    | "external"
    | "unavailable";
  /** When the measured attempt of the workflow run entered GitHub's queue. */
  queued?: string;
  attempts?: number;
  run?: string;
  /**
   * Minutes along the jobs that decided when the check finished. The parts
   * add up to `elapsed`, so no wait counts twice.
   */
  minutes?: {
    elapsed: number;
    runnerWait: number;
    execution: number;
    scheduling: number;
    unknown: number;
  };
  /** Each job on that path, the required verdict last. */
  path?: {
    job: string;
    url: string;
    labels: string[];
    status: string;
    created: string;
    started: string | null;
    completed: string | null;
    runnerWait: number;
    execution: number;
  }[];
  /** Runs of the same workflow on this commit under an earlier ref. */
  superseded?: { ref: string; url: string; status: string }[];
  /** Median minutes the check ran on this epic's verified landings. */
  baselineMinutes?: number | null;
  advice: string;
  evidence: string[];
}

// shortcut: GitHub's jobs API names no `needs`, so a job's upstream is the
// job that finished latest at most this long before it was created. Read
// the workflow file if a workflow's stages are scheduled further apart.
const stageGap = 5;
const round = (n: number) => Math.round(n * 100) / 100;
const waiting = new Set(["queued", "waiting", "pending", "requested"]);

/** A job's runner wait and execution at `now`. */
function timing(j: JobRead, now: string) {
  // A job still waiting for a runner can report a placeholder start time.
  const started = waiting.has(j.status) ? null : j.started_at,
    end = j.status === "completed" ? (j.completed_at ?? now) : now;
  return {
    started,
    end,
    runnerWait: minutes(j.created_at, started ?? end),
    execution: started ? minutes(started, end) : 0,
  };
}

function median(values: number[]) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b),
    i = (s.length - 1) / 2;
  return (s[Math.floor(i)] + s[Math.ceil(i)]) / 2;
}

/** The check's median run time on up to ten of the epic's landings. */
export function baseline(state: Journal, check: string) {
  const runs = Object.values(state.tasks)
    .filter((t) => t.finished)
    .sort((a, b) => a.finished!.at.localeCompare(b.finished!.at))
    .flatMap((t) =>
      (t.finished!.checks ?? [])
        .filter((c) => c.name === check)
        .flatMap((c) => c.runs ?? []),
    )
    .filter((r) => r.startedAt && r.completedAt)
    .slice(-10)
    .map((r) => minutes(r.startedAt!, r.completedAt!));
  const m = median(runs);
  return m === null ? null : round(m);
}

/** Diagnoses one slow check from what GitHub returned for its commit. */
export function diagnose(input: {
  check: string;
  commit: string;
  now: string;
  checkRuns: CheckRunRead[];
  runs: WorkflowRunRead[];
  jobs: (runId: number) => JobRead[];
  baselineMinutes?: number | null;
}): Delay {
  const { check, commit, now } = input,
    base = { check, commit, ref: null };
  const cr = input.checkRuns.find((r) => r.name === check);
  if (!cr)
    return {
      ...base,
      kind: "missing",
      advice: `No check run named ${check} reports on ${commit} yet. Check that its workflow triggers on this event and ref.`,
      evidence: [],
    };
  const runId = /\/actions\/runs\/(\d+)\//.exec(cr.details_url ?? "")?.[1],
    run = runId && input.runs.find((r) => r.id === +runId);
  if (cr.app?.slug !== "github-actions") {
    const ran = cr.started_at
      ? round(minutes(cr.started_at, cr.completed_at ?? now))
      : null;
    return {
      ...base,
      kind: "external",
      advice: `${check} isn't a GitHub Actions job Avoozl can read${ran === null ? "" : `; it has run ${ran} minutes`}. Inspect it on its own page.`,
      evidence: [cr.details_url || cr.html_url],
    };
  }
  if (!run)
    return {
      ...base,
      kind: "unknown",
      advice: `GitHub listed no workflow run on ${commit} for ${check}. Inspect the check.`,
      evidence: [cr.details_url || cr.html_url],
    };
  const jobs = input.jobs(run.id),
    queued = run.run_started_at ?? run.created_at;
  const verdict =
    jobs.find((j) => j.id === cr.id) ?? jobs.find((j) => j.name === check);
  const superseded = input.runs
    .filter(
      (r) =>
        r.id !== run.id &&
        r.name === run.name &&
        r.head_sha === run.head_sha &&
        r.head_branch !== run.head_branch &&
        Date.parse(r.created_at) <= Date.parse(run.created_at),
    )
    .map((r) => ({ ref: r.head_branch, url: r.html_url, status: r.status }));
  const measured = {
    ...base,
    ref: run.head_branch,
    queued,
    attempts: run.run_attempt,
    run: run.html_url,
    ...(superseded.length ? { superseded } : {}),
  };
  if (!verdict)
    return {
      ...measured,
      kind: "unknown",
      advice: `${run.html_url} lists no job for ${check}. Inspect the run.`,
      evidence: [run.html_url],
    };
  // Walk back from the verdict along the jobs whose finish created the next.
  const chain = [verdict];
  let scheduling = 0;
  for (let cur = verdict; ; ) {
    const created = Date.parse(cur.created_at);
    const before = jobs
      .filter(
        (j) =>
          !chain.includes(j) &&
          j.status === "completed" &&
          j.completed_at &&
          Date.parse(j.completed_at) <= created &&
          minutes(j.completed_at, cur.created_at) <= stageGap,
      )
      .sort(
        (a, b) => Date.parse(b.completed_at!) - Date.parse(a.completed_at!),
      )[0];
    if (!before) {
      // A job created with its run has no upstream; any other start is unknown.
      const lead = minutes(queued, cur.created_at);
      if (lead <= stageGap) scheduling += lead;
      break;
    }
    scheduling += minutes(before.completed_at!, cur.created_at);
    chain.unshift(before);
    cur = before;
  }
  const path = chain.map((j) => {
    const t = timing(j, now);
    return {
      job: j.name,
      url: j.html_url,
      labels: j.labels,
      status: j.status,
      created: j.created_at,
      started: t.started,
      completed: j.status === "completed" ? j.completed_at : null,
      runnerWait: round(t.runnerWait),
      execution: round(t.execution),
    };
  });
  const end = timing(verdict, now).end,
    elapsed = minutes(queued, end),
    runnerWait = path.reduce((n, p) => n + p.runnerWait, 0),
    execution = path.reduce((n, p) => n + p.execution, 0);
  scheduling = Math.min(
    scheduling,
    Math.max(0, elapsed - runnerWait - execution),
  );
  const unknown = Math.max(0, elapsed - runnerWait - execution - scheduling);
  const total = {
    elapsed: round(elapsed),
    runnerWait: round(runnerWait),
    execution: round(execution),
    scheduling: round(scheduling),
    unknown: round(unknown),
  };
  const v = path.at(-1)!,
    verdictText = `The ${check} verdict waited ${v.runnerWait} minutes for a runner and ran ${v.execution}.`,
    waitedMost = [...path].sort((a, b) => b.runnerWait - a.runnerWait)[0],
    ranMost = [...path].sort((a, b) => b.execution - a.execution)[0];
  const advise = (kind: Delay["kind"], advice: string, evidence: string[]) => ({
    ...measured,
    kind,
    minutes: total,
    path,
    ...(input.baselineMinutes !== undefined
      ? { baselineMinutes: input.baselineMinutes }
      : {}),
    advice: `${advice} ${verdictText}`,
    evidence: [...new Set(evidence)],
  });
  // A push run on a commit the merge queue already passed proves nothing new.
  const passed =
    run.event === "push" &&
    input.runs.find(
      (r) =>
        r.id !== run.id &&
        r.name === run.name &&
        r.head_sha === run.head_sha &&
        r.event === "merge_group" &&
        r.status === "completed" &&
        r.conclusion === "success",
    );
  if (passed)
    return advise(
      "repeated",
      `The push run on ${run.head_branch} builds ${commit} again after its merge queue run ${passed.html_url} passed. Skip push runs on commits the merge queue built.`,
      [run.html_url, passed.html_url],
    );
  if (superseded.length) {
    const live = superseded.filter((s) => s.status !== "completed");
    return advise(
      "rebuilt",
      `GitHub built ${commit} again on ${run.head_branch} after the queue was rebuilt; times count from that run only. ${superseded.length} earlier run${superseded.length === 1 ? "" : "s"} on ${superseded.map((s) => s.ref).join(", ")}${live.length ? `, ${live.length} still using runners,` : ""} built a ref the queue replaced. Cancel jobs for replaced queue refs and build fewer speculative merge candidates.`,
      [run.html_url, ...superseded.map((s) => s.url)],
    );
  }
  const other = scheduling + unknown;
  if (runnerWait >= execution && runnerWait >= other)
    return advise(
      "runner-wait",
      `Jobs on the path waited ${total.runnerWait} minutes for runners against ${total.execution} running, most on ${waitedMost.job} (${waitedMost.labels.join(", ") || "no labels"}). The runner pool is the bottleneck: build fewer speculative merge candidates or cancel jobs for verified dead queue refs.`,
      [waitedMost.url, v.url],
    );
  if (execution >= other) {
    const slower =
      ranMost === v && input.baselineMinutes
        ? ` Landed runs of ${check} took a median ${input.baselineMinutes} minutes.`
        : "";
    return advise(
      "execution",
      `Jobs on the path ran ${total.execution} minutes against ${total.runnerWait} waiting for runners. Investigate the build or test steps of ${ranMost.job}, which ran ${ranMost.execution} minutes.${slower}`,
      [ranMost.url, v.url],
    );
  }
  return advise(
    "unknown",
    `${total.unknown} of ${total.elapsed} minutes before ${path[0].job} has no job Avoozl can tie to it. Inspect the run.`,
    [run.html_url, v.url],
  );
}

/**
 * Adds a delay diagnosis to each row whose checks are flagged slow. Reads
 * jobs only for those rows, each commit's reads once a pass. MQ19.1: with
 * `capOf`, which gives a queue base's cap in force, a slow queued commit's
 * first diagnosis with minutes becomes a build sample on `state`.
 */
export function diagnoseRows(
  hub: GitHub,
  rows: Row[],
  state: Journal,
  now: string,
  policy: Policy,
  capOf?: (d: NonNullable<Row["claim"]>["destination"]) => number | undefined,
) {
  const reads = new Map<
      string,
      | {
          checkRuns: CheckRunRead[];
          runs: WorkflowRunRead[];
          jobs: Map<number, JobRead[]>;
          delays: Map<string, Delay>;
        }
      | Error
    >(),
    queues = new Map<string, ReturnType<GitHub["mergeQueue"]>>();
  for (const row of rows) {
    const d = row.claim?.destination,
      p = row.phase,
      slow =
        p.kind === "checks"
          ? !!row.notice
          : p.kind === "merge-queue" &&
            minutes(p.since, now) >= 30 + policy.sweepMinutes;
    if (!d || !p.head || !slow) continue;
    let commit = p.head,
      building = 0;
    if (p.kind === "merge-queue") {
      const key = `${d.repository}:${d.base}`.toLowerCase(),
        number = +(row.pullUrl?.split("/").at(-1) ?? NaN);
      try {
        if (!queues.has(key))
          queues.set(key, hub.mergeQueue(d.repository, d.base));
      } catch (e) {
        if (!(e instanceof GitHubHttpError)) throw e;
        queues.set(key, []);
      }
      const entry = queues.get(key)!.find((e) => e.number === number);
      if (!entry?.commit) continue;
      commit = entry.commit;
      // MQ19.1: the entries GitHub was building in this queue read.
      building = queues.get(key)!.filter((e) => e.commit).length;
    }
    // A queued commit's checks are its own, so none of the PR's count.
    const passed = new Set(
        p.kind === "checks" ? row.checks?.map((c) => c.name) : [],
      ),
      slowChecks = requiredChecks(d).filter((n) => !passed.has(n)),
      key = `${d.repository}@${commit}`.toLowerCase();
    if (!slowChecks.length) continue;
    if (!reads.has(key)) {
      try {
        reads.set(key, {
          checkRuns: hub.commitCheckRuns(d.repository, commit),
          runs: hub.workflowRuns(d.repository, commit),
          jobs: new Map(),
          delays: new Map(),
        });
      } catch (e) {
        if (!(e instanceof GitHubHttpError)) throw e;
        reads.set(key, e);
      }
    }
    const read = reads.get(key)!;
    if (read instanceof Error) {
      row.delay = slowChecks.map((check) => ({
        check,
        commit,
        ref: null,
        kind: "unavailable",
        advice: `GitHub refused the job read (${read.message}). The phase has waited ${round(minutes(p.since, now))} minutes; inspect the checks on ${row.pullUrl ?? commit}.`,
        evidence: row.pullUrl ? [row.pullUrl] : [],
      }));
      continue;
    }
    const delays = slowChecks.flatMap((check) => {
      const done = read.checkRuns.find((r) => r.name === check);
      if (done?.status === "completed" && done.conclusion === "success")
        return [];
      if (!read.delays.has(check))
        try {
          read.delays.set(
            check,
            diagnose({
              check,
              commit,
              now,
              checkRuns: read.checkRuns,
              runs: read.runs,
              jobs: (id) => {
                if (!read.jobs.has(id))
                  read.jobs.set(id, hub.runJobs(d.repository, id));
                return read.jobs.get(id)!;
              },
              baselineMinutes: baseline(state, check),
            }),
          );
        } catch (e) {
          if (!(e instanceof GitHubHttpError)) throw e;
          read.delays.set(check, {
            check,
            commit,
            ref: null,
            kind: "unavailable",
            advice: `GitHub refused the job read (${e.message}). Inspect the checks on ${row.pullUrl ?? commit}.`,
            evidence: row.pullUrl ? [row.pullUrl] : [],
          });
        }
      return [read.delays.get(check)!];
    });
    if (delays.length) row.delay = delays;
    // MQ19.1, MQ19.5: the slowest check's minutes, from reads made above.
    const cap = p.kind === "merge-queue" ? capOf?.(d) : undefined,
      slowest = delays
        .filter((x) => x.minutes)
        .sort((a, b) => b.minutes!.elapsed - a.minutes!.elapsed)[0]?.minutes,
      base = `${d.repository}:${d.base}`.toLowerCase(),
      kept = (state.capSamples ??= {})[base] ?? [];
    if (cap === undefined || !slowest || kept.some((x) => x.commit === commit))
      continue;
    state.capSamples[base] = [
      ...kept,
      {
        at: now,
        commit,
        building,
        cap,
        runnerWait: slowest.runnerWait,
        execution: slowest.execution,
      },
    ].slice(-keptSamples);
  }
  if (state.capSamples && !Object.keys(state.capSamples).length)
    delete state.capSamples;
}

/** One line per diagnosed delay, for the text report. */
export const delayNotices = (rows: Row[]) =>
  rows.flatMap((r) =>
    (r.delay ?? []).map(
      (d) =>
        `${r.task} ${d.check} (${d.kind}): ${d.advice}${d.evidence.length ? ` Evidence: ${d.evidence.join(" ")}` : ""}`,
    ),
  );
