#!/usr/bin/env node
import { activity } from "./activity.ts";
import { RateLimited } from "./poll-cache.ts";
import { graph } from "./graph.ts";
import { handoff } from "./handoff.ts";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { GitHub, SetupNeeded } from "./github.ts";
import { draft, validate, type Chain, type Plan } from "./plan.ts";
import { epicsAndSamples, git, loadApproved, mergedEpics } from "./source.ts";
import { repository } from "./policy.ts";
import { checkoutRepo, trackerPolicy } from "./tracker.ts";
import { introduction, setup, setupText, type SetupReport } from "./setup.ts";
import { Contention, Ledger } from "./state.ts";
import { runPass, type Context, type Report } from "./pass.ts";
import { heartbeat, performanceNotices } from "./health.ts";
import { delayNotices } from "./delay.ts";
import { externalWorker } from "./host.ts";
import { specName } from "./spec/folders.ts";
import { reportLens, reviewText } from "./review.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { Evaluation, pilotReport, statusFields, type Gate } from "./gate.ts";
import { readEpics } from "./gate-epics.ts";
import { plannedSpecIssues } from "./spec-issues.ts";
import { answer } from "./answer.ts";
import { askYes, gateSetup, isTerminal } from "./gate-setup.ts";
import { projectsSetup, recordedBoards, storedRows } from "./projects-setup.ts";
import { namedJump } from "./named-jump.ts";
import { readFolders } from "./spec/folders.ts";

const flags = {
  list: { type: "boolean" },
  pr: { type: "string", multiple: true },
  issue: { type: "string", multiple: true },
  cursor: { type: "string" },
  quiet: { type: "boolean" },
  draft: { type: "boolean" },
  pause: { type: "boolean" },
  resume: { type: "boolean" },
  release: { type: "boolean" },
  refresh: { type: "boolean" },
  prune: { type: "boolean" },
  root: { type: "string" },
  repo: { type: "string" },
  json: { type: "boolean" },
  session: { type: "string" },
  runner: { type: "string" },
  mine: { type: "boolean" },
  land: { type: "string" },
  only: { type: "string", multiple: true },
  destination: { type: "string" },
  harness: { type: "string" },
  lens: { type: "string" },
  head: { type: "string" },
  start: { type: "boolean" },
  verdict: { type: "string" },
  body: { type: "string" },
  since: { type: "string" },
  "plan-updates": { type: "string" },
  "plan-issues": { type: "string" },
  "status-only": { type: "boolean" },
  preview: { type: "boolean" },
  key: { type: "string" },
  require: { type: "boolean" },
  yes: { type: "boolean" },
  create: { type: "string" },
  unblocks: { type: "string" },
  "quiet-chains": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;
type Args = ReturnType<typeof argumentsOf>;
function argumentsOf(argv: string[], command?: string) {
  const args = parseArgs({
    args: argv,
    options: flags,
    allowPositionals: true,
  });
  if (args.values.runner !== undefined && !path.isAbsolute(args.values.runner))
    throw Error("Supply an absolute path to the external runner executable.");
  if (
    args.values.runner &&
    (args.values.session ||
      args.values.mine ||
      args.values.land ||
      args.values.only ||
      args.values.destination)
  )
    throw Error("Choose a laptop session or an external runner.");
  if (
    (args.values.mine ||
      args.values.land ||
      args.values.only ||
      // MQ11.5: `queue jump --destination` names a destination key.
      (args.values.destination && command !== "queue")) &&
    !args.values.session
  )
    throw Error("Task pickup filters require a local session.");
  return args;
}
function rootOf(args: Args) {
  return args.values.root
    ? path.resolve(args.values.root)
    : git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
}
function nameOf(args: Args, tasks = false) {
  // RC4.3: `handoff SPEC --prune TASK...` names tasks after the spec.
  if (tasks ? !args.positionals.length : args.positionals.length !== 1)
    throw Error("Name one epic spec.");
  return specName(path.basename(args.positionals[0]).replace(/\.md$/, ""));
}
function remote(args: Args) {
  const hub = new GitHub(),
    root = rootOf(args),
    repo = args.values.repo ? repository(args.values.repo) : checkoutRepo(root),
    p = trackerPolicy(hub, repo);
  hub.gateApp = p.gateApp;
  hub.labels = p.labels;
  return { root, hub, repo, p };
}
function checkCurrentTracker() {
  let repo: string;
  try {
    repo = checkoutRepo(process.cwd(), true);
  } catch {
    return;
  }
  trackerPolicy(new GitHub(), repo);
}
type Remote = ReturnType<typeof remote>;
function pass(
  args: Args,
  write: boolean,
  name: string,
  {
    root,
    hub,
    repo,
    p,
    onUpdateCandidate,
  }: Remote & Pick<Context, "onUpdateCandidate">,
  transfer = false,
  samples?: Context["samples"],
) {
  const ledger = new Ledger(hub, repo, name);
  if (args.values.runner && !p.unattended)
    throw Error("This tracker uses laptop sessions.");
  const login = hub.login();
  const checkout =
    args.values.session && args.values.repo && !args.values.destination
      ? checkoutRepo(root)
      : undefined;
  const facts = loadApproved(root, repo, p, name, hub);
  const context = {
    ...facts,
    repo,
    hub,
    policy: p,
    ledger,
    login,
    now: new Date().toISOString(),
    worker: args.values.runner ? externalWorker(args.values.runner) : undefined,
    destination: args.values.destination
      ? repository(args.values.destination)
      : checkout?.toLowerCase() !== repo.toLowerCase()
        ? checkout
        : undefined,
    mine: args.values.mine,
    land: args.values.land,
    only: args.values.only,
    session: args.values.session,
    scheduled: !!args.values.runner,
    onUpdateCandidate,
    samples,
  };
  for (let tries = 0; ; tries++) {
    try {
      if (transfer) {
        const modes = (
          ["pause", "resume", "release", "refresh", "prune"] as const
        ).filter((m) => args.values[m]);
        if (modes.length > 1) throw Error("Choose one handoff action.");
        return handoff(
          context,
          modes[0] ?? "inspect",
          args.positionals.slice(1),
        );
      }
      const report = runPass(context, write);
      if (
        report.diagnostics.length ||
        (args.values.runner &&
          ([...report.rows, ...report.waits].some((r) => r.notice) ||
            report.performance.some((p) => p.investigate)))
      )
        process.exitCode = 1;
      return report;
    } catch (e) {
      if (!(e instanceof Contention) || tries >= 2) throw e;
    }
  }
}
function monitor(name: string, { root, p, hub, repo }: Remote) {
  const { state } = new Ledger(hub, repo, name).read();
  const active = !state.paused && !state.completed;
  const start =
    state.activatedAt ??
    (active && p.unattended
      ? loadApproved(root, repo, p, name, hub).approvals[name]?.at
      : undefined);
  const h = heartbeat(
    state.heartbeat,
    new Date().toISOString(),
    p,
    active,
    start,
  );
  if (h.overdue) process.exitCode = 2;
  return h;
}
// GP1.1: the gate reads every merged epic with a read-only pass, once a run.
function gateOf(a: Args, r: Remote): Gate {
  const {
    GITHUB_SERVER_URL: server,
    GITHUB_REPOSITORY: run,
    GITHUB_RUN_ID: id,
  } = process.env;
  // The gate and its passes write only statuses, so each read can answer
  // once a run, and the open PR query answers the passes' PR reads too.
  const s = { ...r, hub: r.hub.snapshot() };
  if (fullClone(r.root, r.repo)) s.hub.clone = { repo: r.repo, root: r.root };
  return {
    hub: s.hub,
    repo: r.repo,
    policy: r.p,
    link:
      server && run && id ? `${server}/${run}/actions/runs/${id}` : undefined,
    epics: (wanted) =>
      readEpics(
        mergedEpics(s.root, s.repo, s.p, s.hub, wanted),
        s,
        !!a.values["plan-updates"],
      ),
    samples: () => [
      ...epicsAndSamples(s.root, s.repo, s.p, s.hub).samples.values(),
    ],
  };
}
/** Whether `root` is a full, not shallow, clone of `repo`. */
function fullClone(root: string, repo: string) {
  try {
    return (
      checkoutRepo(root).toLowerCase() === repo.toLowerCase() &&
      git(root, ["rev-parse", "--is-shallow-repository"]).trim() === "false"
    );
  } catch {
    return false;
  }
}
function evaluate(g: Gate, pulls: { repo: string; number: number }[]) {
  const runs = new Map<string, Evaluation>(),
    out = [];
  for (const { repo, number } of pulls) {
    const key = repo.toLowerCase();
    if (!runs.has(key)) runs.set(key, new Evaluation(g, repo));
    out.push(...runs.get(key)!.run([number]));
  }
  return unreadable(out);
}
function unreadable<T extends { reason: string }>(out: T[]) {
  if (out.some((v) => v.reason.startsWith("Avoozl state unreadable")))
    process.exitCode = 1;
  return out;
}
function numbers(values: string[] = []) {
  if (
    values.some(
      (v) => !/^[1-9]\d*$/.test(v) || !Number.isSafeInteger(Number(v)),
    )
  )
    throw Error("Supply a positive PR or issue number.");
  return values.map(Number);
}
const commands = [
  {
    command: "activity",
    help: "activity [--repo OWNER/REPO] [--pr NUMBER ...] [--issue NUMBER ...] [--cursor CURSOR] [--quiet] [--json]",
    run: (a: Args) => {
      if (a.positionals.length)
        throw Error("Select activity targets with --repo, --pr and --issue.");
      const repo = a.values.repo
        ? repository(a.values.repo)
        : checkoutRepo(rootOf(a));
      const report = activity(
        new GitHub(),
        repo,
        numbers(a.values.issue),
        numbers(a.values.pr),
        a.values.cursor,
      );
      if (
        a.values.quiet &&
        report.cursor === a.values.cursor &&
        !report.resynced
      )
        return;
      return report;
    },
  },
  {
    command: "setup",
    help: "setup [--harness codex|claude] [--repo OWNER/TRACKER] [--json]",
    run: (a: Args) => {
      if (a.positionals.length)
        throw Error(
          "Run setup from your SDK checkout or supply --repo OWNER/TRACKER.",
        );
      const report = setup(
        path.resolve(a.values.root ?? "."),
        a.values.repo,
        a.values.harness,
      );
      if (report.state !== "ready" && report.state !== "tracker-policy")
        process.exitCode = 1;
      return report;
    },
  },
  {
    command: "validate",
    help: "validate SPEC_NAME [--root PATH] [--json] [--quiet-chains]",
    run: (a: Args) => {
      const plan = validate(rootOf(a), nameOf(a));
      if (a.values["quiet-chains"]) plan.chains = [];
      if (plan.diagnostics.length) process.exitCode = 1;
      return plan;
    },
  },
  {
    command: "status",
    help: "status SPEC|--list [--repo OWNER/REPO] [--json]",
    run: (a: Args) => {
      if (a.values.list && a.positionals.length)
        throw Error("Use --list without a spec name.");
      const r = remote(a);
      if (!a.values.list) return pass(a, false, nameOf(a), r);
      return mergedEpics(r.root, r.repo, r.p, r.hub);
    },
  },
  {
    command: "graph",
    help: "graph SPEC [--draft --root PATH] | graph SPEC|--list [--repo OWNER/REPO] > epic.svg",
    run: (a: Args) => {
      if (a.values.json) throw Error("Graph writes an SVG image to stdout.");
      if (a.values.draft) {
        if (a.values.repo || a.values.list)
          throw Error("Name one draft in the local tracker checkout.");
        return graph([draft(rootOf(a), nameOf(a))]);
      }
      if (a.values.list && a.positionals.length)
        throw Error("Use --list without a spec name.");
      const r = remote(a);
      const names = a.values.list
        ? mergedEpics(r.root, r.repo, r.p, r.hub)
        : [nameOf(a)];
      return graph(names.map((name) => pass(a, false, name, r) as Report));
    },
  },
  {
    command: "advance",
    help: "advance SPEC --session ID [--mine] [--destination OWNER/REPO] [--only TASK ...] [--land TASK|*] | advance [SPEC] --runner PATH [--repo OWNER/REPO] [--json]",
    run: (a: Args) => {
      if (!a.values.runner && !a.values.session?.trim())
        throw Error("Specify a stable --session ID or --runner PATH.");
      const r = remote(a);
      if (a.values.runner && !a.positionals.length) {
        if (!r.p.unattended) return [];
        // MQ19.4, MQ19.5: each epic falls back on the lowest cap any merged
        // epic's samples measured, as the gate does, from the states the
        // search for epics already read.
        const { names: epics, samples } = epicsAndSamples(
          r.root,
          r.repo,
          r.p,
          r.hub,
        );
        const results = [];
        for (const name of epics) {
          try {
            results.push(pass(a, true, name, r, false, samples));
          } catch (error) {
            process.exitCode = 1;
            if (error instanceof RateLimited) {
              results.push({
                epic: name,
                error: error.message,
                retryAt: error.retryAt,
              });
              break;
            }
            results.push({ epic: name, error: String(error) });
          }
        }
        return results;
      }
      return pass(a, true, nameOf(a), r);
    },
  },
  {
    command: "handoff",
    help: "handoff SPEC [--pause | --release --session ID | --resume | --refresh | --prune [TASK...]] [--json]",
    run: (a: Args) =>
      pass(
        a,
        !!(
          a.values.pause ||
          a.values.release ||
          a.values.resume ||
          a.values.refresh ||
          a.values.prune
        ),
        nameOf(a, !!a.values.prune),
        remote(a),
        true,
      ),
  },
  {
    command: "review",
    help: "review TASK --lens ID --head SHA (--start | --verdict approve|changes|accept --body FILE) [--repo OWNER/REPO] [--json]",
    run: (a: Args) => {
      const { lens, head, start, verdict, body } = a.values;
      if (a.positionals.length !== 1) throw Error("Name one task.");
      if (!lens || !head) throw Error("Name the --lens and its --head SHA.");
      if (!!start === !!(verdict || body))
        throw Error("Choose --start or --verdict with --body.");
      if (
        !start &&
        (!body || !["approve", "changes", "accept"].includes(verdict ?? ""))
      )
        throw Error(
          "Give --verdict approve, changes or accept, and a --body file.",
        );
      const { hub, p } = remote(a);
      return reportLens(
        hub,
        p,
        a.positionals[0],
        lens,
        head,
        start
          ? { start }
          : {
              verdict: verdict as "approve" | "changes" | "accept",
              body: readFileSync(body!, "utf8"),
            },
      );
    },
  },
  {
    command: "gate",
    help: "gate [OWNER/REPO#]PR ... | gate report --since DATE [--repo OWNER/TRACKER] [--json] | gate setup --repo OWNER/REPO [--preview] [--key FILE] [--require [--yes]]",
    run: (a: Args) => {
      if (a.positionals[0] === "setup") {
        const { repo, preview, key, require, yes } = a.values;
        if (a.positionals.length !== 1 || !repo)
          throw Error("Give gate setup one --repo OWNER/REPO.");
        return gateSetup({ repo, preview, key, require, yes });
      }
      const r = remote(a);
      if (a.positionals[0] === "report") {
        if (a.positionals.length !== 1 || !a.values.since)
          throw Error("Give gate report one --since date.");
        const states = mergedEpics(r.root, r.repo, r.p, r.hub).map(
          (name) => new Ledger(r.hub, r.repo, name).read().state,
        );
        const bases = new Map(
          Object.values(r.p.repositories).map((d) => [
            `${d.repository}:${d.base}`.toLowerCase(),
            d,
          ]),
        );
        return [...bases.values()].map((d) => ({
          repository: d.repository,
          base: d.base,
          ...pilotReport(r.hub, d.repository, d.base, states, a.values.since!),
        }));
      }
      if (a.values.since) throw Error("Use --since with gate report.");
      if (!a.positionals.length) throw Error("Name a PR.");
      return evaluate(
        gateOf(a, r),
        a.positionals.map((v) => {
          const m = /^(?:([\w.-]+\/[\w.-]+)#)?([1-9]\d*)$/.exec(v);
          if (!m) throw Error(`Name a PR as NUMBER or OWNER/REPO#NUMBER: ${v}`);
          return { repo: m[1] ? repository(m[1]) : r.repo, number: +m[2] };
        }),
      );
    },
  },
  {
    command: "projects",
    help: "projects setup --repo OWNER/TRACKER [--create OWNER] [--yes]",
    run: async (a: Args) => {
      if (a.positionals.join(" ") !== "setup" || !a.values.repo)
        throw Error("Give projects setup one --repo OWNER/TRACKER.");
      const { create, yes } = a.values;
      if (create !== undefined && !/^[A-Za-z\d-]+$/.test(create))
        throw Error("Give --create a user or organization login.");
      const hub = new GitHub(),
        repo = repository(a.values.repo),
        root = path.resolve(a.values.root ?? ".");
      process.exitCode = await projectsSetup(
        { repo, create, yes },
        {
          hub,
          log: console.log,
          terminal: isTerminal(),
          ask: askYes,
          recorded: recordedBoards(root, repo, hub),
          ...storedRows(root, repo, hub),
        },
      );
    },
  },
  {
    command: "event",
    help: "event EVENT.json [--repo OWNER/TRACKER] [--plan-updates FILE] [--plan-issues FILE] [--status-only] [--json]",
    run: (a: Args) => {
      if (a.positionals.length !== 1) throw Error("Give one event file.");
      // The event names only the destination: every open PR is evaluated.
      const payload = JSON.parse(readFileSync(a.positionals[0], "utf8"));
      const r = remote(a),
        dest = repository(payload.repository?.full_name ?? r.repo);
      const evaluation = new Evaluation(gateOf(a, r), dest);
      // GP9.3, GP9.5: commands and stops are answered before the gate. A
      // failed answer, such as an App without issue writes, still lets the
      // gate post, and the next run answers again.
      try {
        answer(evaluation, payload);
      } catch (e) {
        process.exitCode = 1;
        console.error(`Answering commands failed: ${(e as Error).message}`);
      }
      const verdicts = unreadable(evaluation.runAll());
      if (a.values["plan-updates"])
        writeFileSync(
          a.values["plan-updates"],
          JSON.stringify(evaluation.branchUpdates()),
        );
      // GP9.2: any tracker run checks, since a queued run may end early
      // and leave a push's task file to the next one (D2).
      if (a.values["plan-issues"])
        writeFileSync(
          a.values["plan-issues"],
          JSON.stringify(
            dest.toLowerCase() === r.repo.toLowerCase()
              ? plannedSpecIssues(r.root, r.repo, r.p, r.hub)
              : [],
          ),
        );
      return a.values["status-only"] ? verdicts.map(statusFields) : verdicts;
    },
  },
  {
    command: "queue",
    help: "queue jump OWNER/REPO#PR [--destination KEY] [--unblocks TASK] [--repo OWNER/REPO] [--root PATH] [--json]",
    run: (a: Args) => {
      // MQ11.5: the driver names one PR that is no task's PR.
      const m =
        a.positionals[0] === "jump" && a.positionals.length === 2
          ? /^([\w.-]+\/[\w.-]+)#([1-9]\d*)$/.exec(a.positionals[1])
          : null;
      if (!m) throw Error("Name one PR: queue jump OWNER/REPO#NUMBER.");
      const r = remote(a),
        task = a.values.unblocks;
      return namedJump({
        hub: r.hub,
        policy: r.p,
        repository: repository(m[1]),
        number: +m[2],
        destination: a.values.destination,
        unblocks:
          task === undefined
            ? undefined
            : {
                task,
                folders: readFolders(r.root),
                state: (epic) => new Ledger(r.hub, r.repo, epic).read().state,
              },
      });
    },
  },
  {
    command: "monitor",
    help: "monitor SPEC [--repo OWNER/REPO] [--json]",
    run: (a: Args) => monitor(nameOf(a), remote(a)),
  },
];
function human(value: unknown) {
  if (value && typeof value === "object" && "registrations" in value)
    return setupText(value as SetupReport);
  if (value && typeof value === "object" && "uncovered" in value) {
    const p = value as Plan;
    return [
      p.name,
      ...p.diagnostics.map((d) => `${d.file}:${d.line} ${d.message}`),
      ...Object.entries(p.uncovered)
        .filter(([, clauses]) => clauses.length)
        .map(
          ([spec, clauses]) =>
            `${spec}: ${clauses.length} uncovered clause${clauses.length === 1 ? "" : "s"}`,
        ),
      ...((p as { chains?: Chain[] }).chains ?? [])
        .filter((c) => c.length > 3)
        .map(
          (c) =>
            `chain: ${c.length} tasks (${c.tasks[0]} -> ... -> ${c.tasks.at(-1)})`,
        ),
    ].join("\n");
  }
  if (value && typeof value === "object" && "rows" in value) {
    const r = value as Report;
    return [
      r.epic,
      ...r.diagnostics.map((d) => `${d.file}:${d.line} ${d.message}`),
      ...[...r.rows, ...r.waits].map(
        (v) =>
          `${v.task}  ${v.phase.kind}  ${v.phase.next}  Owner ${v.phase.owner}. Next check ${v.phase.until}.${v.notice ? " " + v.notice : ""}`,
      ),
      ...r.integrations
        .filter((i) => i.state === "merged")
        .map((i) => `${i.repository}: ${i.from} to ${i.to}. ${i.next}`),
      ...(r.publication
        ? [
            `Publication ${r.publication.authorized ? "authorized" : "awaiting sign-off"} (${r.publication.task}).`,
          ]
        : []),
      ...r.actions,
      ...(r.warnings ?? []).map((w) => `Warning (${w.kind}): ${w.detail}`),
      ...(r.retired.length
        ? [`No pass reads these refs. Delete them: ${r.retired.join(", ")}`]
        : []),
      ...r.reviews.map(reviewText),
      ...performanceNotices(r.performance),
      ...delayNotices(r.rows),
      ...r.assignments.map((a) => JSON.stringify(a, null, 2)),
      `Next wake: ${r.wake}`,
    ].join("\n");
  }
  return JSON.stringify(value, null, 2);
}
async function main(argv = process.argv.slice(2)) {
  try {
    const [word, ...rest] = argv,
      entry = commands.find((e) => e.command === word);
    if (word === "--version" || word === "-v") {
      // The package root sits one level above both src/ and dist/.
      const { version } = JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      ) as { version: string };
      console.log(version);
      return;
    }
    if (!entry && !["help", "--help", "-h", undefined].includes(word))
      throw Error(`Unknown command ${word}.`);
    const args = argumentsOf(rest, entry?.command);
    if (args.values.unblocks !== undefined && entry?.command !== "queue")
      throw Error("Use --unblocks with queue jump.");
    if (
      (args.values.issue ||
        args.values.pr ||
        args.values.quiet ||
        args.values.cursor !== undefined) &&
      entry?.command !== "activity"
    )
      throw Error("Use --pr, --issue, --cursor and --quiet with activity.");
    // DR1.1: a selection needs one epic, checked before any read or write.
    if (
      args.values.only &&
      (entry?.command !== "advance" || args.positionals.length !== 1)
    )
      throw Error("Use --only with advance SPEC.");
    if (args.values.since !== undefined && entry?.command !== "gate")
      throw Error("Use --since with gate report.");
    const projects = entry?.command === "projects";
    if (
      (["preview", "key", "require", "yes"] as const).some(
        (f) => args.values[f] !== undefined && !(projects && f === "yes"),
      ) &&
      (entry?.command !== "gate" || args.positionals[0] !== "setup")
    )
      throw Error("Use --preview, --key, --require and --yes with gate setup.");
    if (args.values.create !== undefined && !projects)
      throw Error("Use --create with projects setup.");
    if (args.values.draft && entry?.command !== "graph")
      throw Error("--draft selects a local spec for graph.");
    if (args.values.harness !== undefined && entry?.command !== "setup")
      throw Error("--harness selects the skill to register with setup.");
    if (
      (["lens", "head", "start", "verdict", "body"] as const).some(
        (f) => args.values[f] !== undefined,
      ) &&
      entry?.command !== "review"
    )
      throw Error(
        "Use --lens, --head, --start, --verdict and --body with review.",
      );
    if (!entry || args.values.help) {
      if (!word)
        console.log(
          `${introduction}\nStart with avoozl setup in your SDK checkout.\n`,
        );
      console.log(
        [
          ...(entry ? [entry] : commands).map((e) => `avoozl ${e.help}`),
          ...(entry ? [] : ["avoozl --version"]),
        ].join("\n"),
      );
      if (!word) checkCurrentTracker();
      return;
    }
    const result = await entry.run(args);
    if (result === undefined) return;
    console.log(
      typeof result === "string"
        ? result
        : args.values.json
          ? JSON.stringify(result, null, 2)
          : human(result),
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const setup =
      e instanceof SetupNeeded
        ? {
            kind: e.kind,
            skill: fileURLToPath(
              new URL("../skill/avoozl-epic/SKILL.md", import.meta.url),
            ),
          }
        : undefined;
    const explanation = setup
      ? `${message}\nRun avoozl setup or ask your coding chat to handle setup using ${setup.skill}.`
      : message;
    console.error(
      argv.includes("--json")
        ? JSON.stringify({
            error: message,
            setup,
            retryAt: e instanceof RateLimited ? e.retryAt : undefined,
          })
        : explanation,
    );
    process.exitCode = 1;
  }
}

void main();
