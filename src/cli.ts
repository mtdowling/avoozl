#!/usr/bin/env node
import { activity } from "./activity.ts";
import { RateLimited } from "./poll-cache.ts";
import { graph } from "./graph.ts";
import { handoff } from "./handoff.ts";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { GitHub, SetupNeeded } from "./github.ts";
import { draft, validate } from "./plan.ts";
import { git, loadApproved, mergedEpics } from "./source.ts";
import { repository } from "./policy.ts";
import { checkoutRepo, trackerPolicy } from "./tracker.ts";
import { introduction, setup, setupText, type SetupReport } from "./setup.ts";
import { Contention, Ledger } from "./state.ts";
import { runPass, type Report } from "./pass.ts";
import { heartbeat, performanceNotices } from "./health.ts";
import { externalWorker } from "./host.ts";
import { specName } from "./spec/folders.ts";
import { reportLens } from "./review.ts";
import { readFileSync } from "node:fs";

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
  root: { type: "string" },
  repo: { type: "string" },
  json: { type: "boolean" },
  session: { type: "string" },
  runner: { type: "string" },
  mine: { type: "boolean" },
  land: { type: "string" },
  destination: { type: "string" },
  harness: { type: "string" },
  lens: { type: "string" },
  head: { type: "string" },
  start: { type: "boolean" },
  verdict: { type: "string" },
  body: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;
type Args = ReturnType<typeof argumentsOf>;
function argumentsOf(argv: string[]) {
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
      args.values.destination)
  )
    throw Error("Choose a laptop session or an external runner.");
  if (
    (args.values.mine || args.values.land || args.values.destination) &&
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
function nameOf(args: Args) {
  if (args.positionals.length !== 1) throw Error("Name one epic spec.");
  return specName(path.basename(args.positionals[0]).replace(/\.md$/, ""));
}
function remote(args: Args) {
  const hub = new GitHub(),
    root = rootOf(args),
    repo = args.values.repo ? repository(args.values.repo) : checkoutRepo(root);
  return { root, hub, repo, p: trackerPolicy(hub, repo) };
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
  { root, hub, repo, p }: Remote,
  transfer = false,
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
    session: args.values.session,
    scheduled: !!args.values.runner,
  };
  for (let tries = 0; ; tries++) {
    try {
      if (transfer) {
        const modes = (["pause", "resume", "release"] as const).filter(
          (m) => args.values[m],
        );
        if (modes.length > 1) throw Error("Choose one handoff action.");
        return handoff(context, modes[0] ?? "inspect");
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
    help: "validate SPEC [--root PATH] [--json]",
    run: (a: Args) => {
      const plan = validate(rootOf(a), nameOf(a));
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
    help: "advance SPEC --session ID [--mine] [--destination OWNER/REPO] [--land TASK|*] | advance [SPEC] --runner PATH [--repo OWNER/REPO] [--json]",
    run: (a: Args) => {
      if (!a.values.runner && !a.values.session?.trim())
        throw Error("Specify a stable --session ID or --runner PATH.");
      const r = remote(a);
      if (a.values.runner && !a.positionals.length) {
        if (!r.p.unattended) return [];
        const epics = mergedEpics(r.root, r.repo, r.p, r.hub);
        const results = [];
        for (const name of epics) {
          try {
            results.push(pass(a, true, name, r));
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
    help: "handoff SPEC [--pause | --release --session ID | --resume] [--json]",
    run: (a: Args) =>
      pass(
        a,
        !!(a.values.pause || a.values.release || a.values.resume),
        nameOf(a),
        remote(a),
        true,
      ),
  },
  {
    command: "review",
    help: "review TASK --lens ID --head SHA (--start | --verdict approve|changes --body FILE) [--repo OWNER/REPO] [--json]",
    run: (a: Args) => {
      const { lens, head, start, verdict, body } = a.values;
      if (a.positionals.length !== 1) throw Error("Name one task.");
      if (!lens || !head) throw Error("Name the --lens and its --head SHA.");
      if (!!start === !!(verdict || body))
        throw Error("Choose --start or --verdict with --body.");
      if (!start && (!body || (verdict !== "approve" && verdict !== "changes")))
        throw Error("Give --verdict approve or changes, and a --body file.");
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
              verdict: verdict as "approve" | "changes",
              body: readFileSync(body!, "utf8"),
            },
      );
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
      ...r.reviews.map(
        (v) =>
          `Review ${v.pullUrl} at ${v.head} with lens ${v.lens} (${v.id}).`,
      ),
      ...performanceNotices(r.performance),
      ...r.assignments.map((a) => JSON.stringify(a, null, 2)),
      `Next wake: ${r.wake}`,
    ].join("\n");
  }
  return JSON.stringify(value, null, 2);
}
function main(argv = process.argv.slice(2)) {
  try {
    const [word, ...rest] = argv,
      entry = commands.find((e) => e.command === word);
    if (!entry && !["help", "--help", "-h", undefined].includes(word))
      throw Error(`Unknown command ${word}.`);
    const args = argumentsOf(rest);
    if (
      (args.values.issue ||
        args.values.pr ||
        args.values.quiet ||
        args.values.cursor !== undefined) &&
      entry?.command !== "activity"
    )
      throw Error("Use --pr, --issue, --cursor and --quiet with activity.");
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
        (entry ? [entry] : commands).map((e) => `avoozl ${e.help}`).join("\n"),
      );
      if (!word) checkCurrentTracker();
      return;
    }
    const result = entry.run(args);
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

main();
