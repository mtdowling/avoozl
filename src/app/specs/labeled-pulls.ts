// Labeled pull requests as one-task specs (workflow v1 rules 11.5 to
// 11.14). An open pull request on the base branch, carrying every
// `labels.execute` label (each added by a writer) and no `labels.exclude`
// label, assigned to this runner's login alone, not edited, renamed or
// pushed to by anyone else since the label, is task `pr-<n>`: its title,
// and its body plus "checks pass on the exact head" as its done bullets.
//
// - The authorized head comes from the head repository's push history (the
//   activity list): the commit the newest push at or before the label event
//   left. GraphQL has no push times.
// - The run gate holds a pull request whose title, body or diff a content
//   rule blocks, whose diff touches the run surface (files that decide what
//   runs), or whose repository's checks run unconfined, until a person runs
//   that exact head anyway (`avoozl run-anyway`).
// - The task claims `avoozl/pr-<n>/pr-<n>` at the authorized head, and lands
//   in the same pull request: its work is pushed to the claim branch, then
//   fast-forwarded to the pull request's own head branch (pr-landing.ts).
// - A removed label, a closed pull request or an ended authorization takes
//   a task that has not started away; a started one holds in Needs you and
//   its claim branch goes. Avoozl never closes, edits or unlabels the pull
//   request. A merged pull request is the task done.
import { digest, statusComplete } from "../../model.ts";
import { personOf } from "../github/github.ts";
import { remoteGit, git } from "../git/git.ts";
import { check, pushLines } from "../content/content-rules.ts";
import { sandboxKind } from "../executors/sandbox.ts";
import {
  claimOf,
  deleteOwnClaim,
  type ClaimGitHub,
} from "../workers/claims.ts";
import { asJob } from "../github/github-jobs.ts";
import {
  isWriter,
  issuePasses,
  labelFilters,
  newestLabeled,
} from "./label-filters.ts";
import type { IssueEvent, Label, LabelReader } from "./label-filters.ts";
import type { Store } from "../store/store.ts";
import type { LabeledPull, Task } from "../../types.ts";

// One pull request as GitHub's REST API lists it, as far as this reads it.
export interface Pull {
  number: number;
  title?: string;
  body?: string | null;
  state?: string;
  draft?: boolean;
  merged_at?: string | null;
  user?: { login?: string } | null;
  assignees?: ({ login?: string } | null)[] | null;
  labels?: Label[];
  base?: { ref?: string } | null;
  head?: {
    ref?: string;
    sha?: string;
    repo?: { full_name?: string } | null;
  } | null;
}
// One entry of a repository's activity list.
export interface Activity {
  after?: string;
  activity_type?: string;
  timestamp?: string;
  actor?: { login?: string } | null;
}
// What one GraphQL read gives for a pull request.
type PullFacts = { edited: string | null | undefined; files: string[] | null };
// The GitHub reads labeled pull requests make.
export interface PullReads extends LabelReader {
  issueEvents?(repository: string, number: number): Promise<IssueEvent[]>;
  graphql?(
    query: string,
    variables: Record<string, unknown>,
    what: string,
  ): Promise<unknown>;
  listPullRequests?(
    repository: string,
    query: { state?: string },
  ): Promise<Pull[]>;
  pullRequest?(repository: string, number: number): Promise<Pull | null>;
  repositoryActivity?(repository: string, branch: string): Promise<Activity[]>;
  heldWorkflowRuns?(
    repository: string,
    sha: string,
  ): Promise<{ id?: number; html_url?: string }[]>;
  approveWorkflowRun?(repository: string, id: number): Promise<unknown>;
}
type Repository = {
  id: string;
  github?: string | null;
  root?: string | null;
  baseBranch?: string | null;
  checks?: Record<string, string[]> | null;
  isolation?: { run?: string; prepare?: string[] } | null;
  worktreeHelper?: string | null;
  [key: string]: unknown;
};
// Why a pull request is not a task, or the event and head that make it one.
type Verdict =
  | { event: { id: string; createdAt: string }; head: string; hold?: string }
  | { reason: string };

const lower = (value: unknown) => String(value ?? "").toLowerCase();
export const pullTaskId = (number: number) => `pr-${number}`;
export const CHECKS_PASS =
  "The repository's checks pass on the exact head that lands.";
// shortcut: a body over this is held, not cut, as for labeled issues.
const MAX_BODY = 4000;
const at = (value: unknown) => Date.parse(String(value));

// The text a task pins from its pull request, and its hash with the head.
export function pinnedPull(pull: Pull, head: string) {
  const text = String(pull.body ?? "").trim() || String(pull.title);
  return { text, hash: digest(`${pull.title}\n\n${text}\n\n${head}`) };
}

// Whether `login` is the pull request's only assignee (rule 11.7).
const soleAssignee = (pull: Pull, login: string) =>
  (pull.assignees ?? []).length === 1 &&
  lower(pull.assignees?.[0]?.login) === login;

// Each pull request's last edit and changed files, from one GraphQL query
// for the repository. A pull request the answer leaves out is unknown.
// shortcut: 100 files per pull request; a larger one reads as unknown
// files and holds at the run gate.
async function pullFacts(
  github: PullReads,
  repository: string,
  numbers: number[],
) {
  const facts = new Map<number, PullFacts>(),
    valid = numbers.filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!valid.length || typeof github.graphql !== "function") return facts;
  const [owner, name] = repository.split("/"),
    fields = valid
      .map(
        (n) =>
          `p${n}: pullRequest(number: ${n}) { lastEditedAt files(first: 100) { totalCount nodes { path } } }`,
      )
      .join(" "),
    data = (await github.graphql(
      `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`,
      { owner, name },
      "read when labeled pull requests were edited and what they change",
    )) as {
      repository?: Record<
        string,
        {
          lastEditedAt?: string | null;
          files?: { totalCount?: number; nodes?: { path?: string }[] };
        } | null
      > | null;
    } | null;
  for (const n of valid) {
    const node = data?.repository?.[`p${n}`];
    if (!node) continue;
    const nodes = node.files?.nodes ?? [];
    facts.set(n, {
      edited: node.lastEditedAt,
      files:
        node.files && (node.files.totalCount ?? 0) <= nodes.length
          ? nodes.map((f) => String(f.path))
          : null,
    });
  }
  return facts;
}

// Whether `pull` authorizes `login` now (rules 11.5 to 11.7): §D1's checks
// in order. `pushed` are the heads Avoozl itself pushed to its head branch.
export async function pullAuthorization(
  pull: Pull | null,
  {
    events,
    edited,
    activity,
    filters,
    permission,
    login,
    base,
    pushed = [],
  }: {
    events: IssueEvent[] | null | undefined;
    edited: string | null | undefined;
    activity: Activity[] | null | undefined;
    filters: ReturnType<typeof labelFilters>;
    permission: (login: string | undefined) => Promise<unknown>;
    login: string;
    base: string;
    pushed?: string[];
  },
): Promise<Verdict> {
  if (!pull) return { reason: "GitHub did not return it" };
  if (pull.state !== "open") return { reason: "it is closed" };
  if (pull.base?.ref !== base)
    return { reason: `its base is ${pull.base?.ref}` };
  if (String(pull.head?.ref ?? "").startsWith("avoozl/"))
    return { reason: "it is a claim branch's pull request" };
  if (!soleAssignee(pull, login))
    return { reason: `it is not assigned to ${login} alone` };
  const passes = await issuePasses(
    pull,
    events,
    { require: filters.execute, exclude: filters.exclude },
    permission,
  );
  if (!passes.pass) return { reason: String(passes.reason) };
  const event = filters.execute
      .map((name) => newestLabeled(events, name))
      .sort((a, b) => at(b?.created_at) - at(a?.created_at))[0],
    labeled = at(event?.created_at);
  if (!event?.id || !event.created_at || Number.isNaN(labeled))
    return { reason: "its label event is unclear" };
  if (
    (events ?? []).some(
      (e) => e?.event === "renamed" && !(at(e.created_at) <= labeled),
    )
  )
    return { reason: "its text changed after the label" };
  if (edited === undefined)
    return { reason: "GitHub did not say whether it was edited" };
  if (edited !== null && !(at(edited) <= labeled))
    return { reason: "its text changed after the label" };
  // The activity list is newest first.
  const pushes = [...(activity ?? [])].sort(
      (a, b) => at(b.timestamp) - at(a.timestamp),
    ),
    authorized = pushes.find((p) => at(p.timestamp) <= labeled)?.after;
  if (!activity || !authorized || /^0+$/.test(authorized))
    return { reason: "its push history is unclear" };
  const later = pushes.filter((p) => at(p.timestamp) > labeled);
  if (
    later.some(
      (p) =>
        p.activity_type === "force_push" ||
        p.activity_type === "branch_deletion" ||
        lower(p.actor?.login) !== login ||
        !pushed.includes(String(p.after)),
    )
  )
    return { reason: "its head changed after the label" };
  const head = String(pull.head?.sha ?? "");
  if (head !== authorized && !pushed.includes(head))
    return { reason: "its head changed after the label" };
  const verdict = {
    event: { id: String(event.id), createdAt: event.created_at },
    head: authorized,
  };
  return String(pull.body ?? "").length > MAX_BODY
    ? { ...verdict, hold: `its body is over ${MAX_BODY} characters` }
    : verdict;
}

// Paths that decide what runs on this machine or in CI (§D2): fixed ones,
// and each path a check or the prepare command names.
const RUN_SURFACE = [
  /^\.github\/(workflows|actions)\//,
  /^\.avoozl\.json$/,
  /^scripts\/worktree$/,
  /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|\.npmrc|pnpm-lock\.yaml|yarn\.lock|\.yarnrc\.yml)$/,
  /^(\.gitattributes|\.gitmodules)$/,
  /^\.(githooks|husky)\//,
];
export function runSurface(files: string[], repository: Repository) {
  const named = new Set(
    [
      ...Object.values(repository.checks ?? {}).flat(),
      ...(repository.isolation?.prepare ?? []),
    ]
      .map((arg) => String(arg).replace(/^\.\//, ""))
      .filter((arg) => arg.includes("/") || arg.includes(".")),
  );
  return files.filter(
    (file) => RUN_SURFACE.some((rule) => rule.test(file)) || named.has(file),
  );
}

// The run gate (§D2) for `pull` at `head`: why it holds, or null. The diff
// is read from a fetch of the pull request's head ref into `root`.
export async function runGate(
  store: Store,
  repository: Repository,
  pull: Pull,
  head: string,
  files: string[] | null,
  { kind = sandboxKind() }: { kind?: unknown } = {},
) {
  const name = `Pull request #${pull.number}`;
  if (repository.isolation?.run === "unconfined" || !kind)
    return `${name} holds an outside author's code, and this repository's checks would run unconfined.`;
  if (!files)
    return `${name} changes more files than Avoozl reads, so it cannot tell whether it changes what runs.`;
  const surface = runSurface(files, repository);
  if (surface.length)
    return `${name} changes files that decide what runs: ${surface.map((f) => `\`${f}\``).join(", ")}.`;
  const lines = [
    { target: `pull:${pull.number}:title`, line: 1, text: String(pull.title) },
    ...String(pull.body ?? "")
      .split("\n")
      .map((text, i) => ({
        target: `pull:${pull.number}:body`,
        line: i + 1,
        text,
      })),
  ];
  if (repository.root)
    try {
      await remoteGit(repository.root, [
        "fetch",
        "--quiet",
        "origin",
        `refs/pull/${pull.number}/head`,
      ]);
      const fetched = await git(repository.root, ["rev-parse", "FETCH_HEAD"]);
      if (fetched !== head)
        return `${name}'s head on GitHub is not its authorized head.`;
      const base = await git(repository.root, [
        "merge-base",
        `origin/${repository.baseBranch || "main"}`,
        head,
      ]);
      lines.push(...pushLines(repository.root, base, head, []));
    } catch {
      return `Avoozl could not read ${name}'s diff.`;
    }
  const result = check(store, {
      boundary: "diff",
      repository: repository.github ?? null,
      target: `pull:${repository.github}#${pull.number}`,
      added: lines,
    }),
    blocking = result.findings.filter((f) => f.action !== "report");
  if (blocking.length || result.unavailable.length)
    return `${name}'s text or diff matches a content rule (${[...new Set([...blocking.map((f) => f.set), ...result.unavailable.map((u) => u.set)])].join(", ")}).`;
  return null;
}

// A fork's workflow runs GitHub holds for a maintainer on the current head
// of a task that passed the run gate: approved when its diff changes
// nothing under .github/, else one hold naming the run (rule 11.11).
async function approveHeld(
  github: PullReads,
  repository: string,
  pull: Pull,
  files: string[] | null,
  waits: Map<string, string>,
  id: string,
) {
  const sha = pull.head?.sha;
  if (!sha || !github.heldWorkflowRuns || !github.approveWorkflowRun) return;
  const runs = await github.heldWorkflowRuns(repository, sha).catch(() => []);
  if (!runs.length) return;
  if (!files || files.some((file) => file.startsWith(".github/"))) {
    waits.set(
      id,
      `Pull request #${pull.number}'s CI waits for a maintainer's approval, and its diff changes .github/, so Avoozl does not approve it. Approve it on GitHub: ${runs[0]?.html_url ?? ""}`,
    );
    return;
  }
  const writer = asJob("ci-approve", github);
  for (const run of runs)
    if (run.id) await writer.approveWorkflowRun?.(repository, run.id);
}

// The run-anyway line a held task's decision ends with.
const runAnywayLine = (id: string, head: string) =>
  ` Read it, then run \`avoozl run-anyway ${id} --head ${head}\` to run this exact head.`;

// The task for one authorized pull request.
function pullTask(
  repository: Repository,
  pull: Pull,
  verdict: { event: LabeledPull["event"]; head: string },
  hold: string | null,
  now: string,
  kept: Partial<LabeledPull> = {},
): Task {
  const { text, hash } = pinnedPull(pull, verdict.head),
    id = pullTaskId(pull.number);
  return {
    id,
    title: String(pull.title ?? "").slice(0, 200),
    acceptance: [text, CHECKS_PASS],
    checks: [],
    status: "planned",
    scope: "runtime",
    kind: "leaf",
    authority: "local",
    repository: repository.id,
    track: "catalog",
    tags: [],
    labeledPull: {
      repository: String(repository.github),
      number: pull.number,
      author: String(pull.user?.login ?? ""),
      head: {
        repository: String(pull.head?.repo?.full_name ?? repository.github),
        ref: String(pull.head?.ref ?? ""),
        sha: verdict.head,
      },
      event: verdict.event,
      ...(kept.pushed?.length ? { pushed: kept.pushed } : {}),
      ...(kept.runAnyway ? { runAnyway: kept.runAnyway } : {}),
      ...(kept.gate ? { gate: kept.gate } : {}),
    },
    // A writer's label is the approval: the definition is pinned here.
    approvedSource: { hash, text },
    dispatch: {
      ready: true,
      state: "authorized",
      reason: "A writer labeled the pull request for this runner.",
    },
    ...(hold ? { decision: hold } : {}),
    needsReview: false,
    createdAt: now,
    updatedAt: now,
  };
}

// One permission read per login.
function permissionOf(github: LabelReader, repository: string) {
  const roles = new Map<string | undefined, unknown>();
  return async (who: string | undefined) => {
    if (!roles.has(who))
      roles.set(who, (await github.permission(repository, who))?.permission);
    return roles.get(who);
  };
}

// The reads one pull request's authorization needs.
async function readOne(
  github: PullReads,
  repository: Repository,
  pull: Pull,
  facts: PullFacts | undefined,
  login: string,
  permission: (who: string | undefined) => Promise<unknown>,
  pushed: string[] = [],
) {
  const name = String(repository.github),
    headRepository = pull.head?.repo?.full_name,
    [events, activity] = await Promise.all([
      github.issueEvents?.(name, pull.number) ?? null,
      headRepository && pull.head?.ref && github.repositoryActivity
        ? github
            .repositoryActivity(headRepository, pull.head.ref)
            .catch(() => null)
        : null,
    ]);
  return pullAuthorization(pull, {
    events,
    edited: facts?.edited,
    activity,
    filters: labelFilters(repository),
    permission,
    login,
    base: repository.baseBranch || "main",
    pushed,
  });
}

// Read each repository's open pull requests once and keep one task per
// labeled pull request. Returns the read errors.
// `kind` is this machine's sandbox, probed only when a gate needs it.
export async function readLabeledPulls(
  store: Store,
  github: (PullReads & Partial<ClaimGitHub>) | null | undefined,
  { kind }: { kind?: unknown } = {},
) {
  if (!github?.listPullRequests || !github.issueEvents) return [];
  const errors: { repository: unknown; error: string }[] = [],
    now = new Date().toISOString(),
    have = new Map(
      store
        .read()
        .tasks.filter((t) => t.labeledPull)
        .map((t) => [t.id, t]),
    ),
    started = new Set(
      store
        .list<{ taskId: string }>("task_deliveries")
        .map((delivery) => delivery.taskId),
    ),
    put: Task[] = [],
    gone = new Set<string>(),
    held = new Map<string, string>(),
    // Holds that keep the claim: CI that waits for a person.
    waits = new Map<string, string>(),
    done = new Set<string>();
  for (const repository of store.list<Repository>("repositories")) {
    const filters = labelFilters(repository),
      name = repository.github;
    if (!name || !filters.execute.length) continue;
    try {
      const login = lower(await personOf(github, name)),
        permission = permissionOf(github, name),
        open = (await github.listPullRequests(name, { state: "open" })) ?? [],
        candidates = open.filter(
          (pull) =>
            soleAssignee(pull, login) &&
            filters.execute.every((label) =>
              (pull.labels ?? []).some(
                (l) =>
                  lower(typeof l === "string" ? l : l?.name) === lower(label),
              ),
            ),
        ),
        facts = await pullFacts(
          github,
          name,
          candidates.map((pull) => pull.number),
        ),
        seen = new Set<string>();
      for (const pull of candidates) {
        const id = pullTaskId(pull.number),
          task = have.get(id),
          pushed = task?.labeledPull?.pushed ?? [],
          verdict = await readOne(
            github,
            repository,
            pull,
            facts.get(pull.number),
            login,
            permission,
            pushed,
          );
        if (!("event" in verdict)) {
          if (task && started.has(id))
            held.set(
              id,
              `Avoozl stopped ${id}: pull request #${pull.number} ${verdict.reason}. Label it again to authorize it as it is now.`,
            );
          continue;
        }
        seen.add(id);
        // Known and unchanged: nothing to write but its held CI.
        if (task && task.labeledPull?.event?.id === verdict.event.id) {
          if (!task.decision)
            await approveHeld(
              github,
              name,
              pull,
              facts.get(pull.number)?.files ?? null,
              waits,
              id,
            );
          continue;
        }
        // Labeled again after its work started: while its claim is held it
        // holds until a person decides, so no second worker starts on new
        // terms. Once a stop has deleted the claim (rule 11.14), the new
        // label starts the task again (LP2.3).
        if (task && started.has(id) && claimOf(store, name, id)) {
          held.set(
            id,
            `Pull request #${pull.number} was labeled again after ${id} started. Delete its claim branch to start again on the new label.`,
          );
          continue;
        }
        // A writer's branch in this repository holds the repository's own
        // code, not an outside author's, so it skips the run gate (§D2).
        const insider =
          lower(pull.head?.repo?.full_name) === lower(name) &&
          isWriter(await permission(pull.user?.login));
        const gate =
          verdict.hold ??
          (insider
            ? null
            : await runGate(
                store,
                repository,
                pull,
                verdict.head,
                facts.get(pull.number)?.files ?? null,
                kind === undefined ? {} : { kind },
              ));
        put.push(
          pullTask(
            repository,
            pull,
            verdict,
            gate
              ? `${gate}${verdict.hold ? "" : runAnywayLine(id, verdict.head)}`
              : null,
            now,
            // Only a run gate hold waits for Run anyway, so only it notifies.
            gate && !verdict.hold ? { gate: { reason: gate, since: now } } : {},
          ),
        );
      }
      // A task whose pull request is no longer a labeled, open candidate.
      for (const task of have.values()) {
        if (task.repository !== repository.id || seen.has(task.id)) continue;
        if (held.has(task.id)) continue;
        const number = task.labeledPull?.number ?? 0,
          current =
            open.find((pull) => pull.number === number) ??
            (await github.pullRequest?.(name, number).catch(() => null)) ??
            null;
        if (current?.merged_at) done.add(task.id);
        else if (started.has(task.id))
          held.set(
            task.id,
            `Avoozl stopped ${task.id}: pull request #${number} ${current?.state === "open" ? "is no longer labeled and assigned to this runner" : "was closed"}. Its claim branch is deleted; the pull request is left as it is.`,
          );
        else gone.add(task.id);
      }
    } catch (error) {
      errors.push({ repository: name, error: (error as Error).message });
    }
  }
  if (!put.length && !gone.size && !held.size && !waits.size && !done.size)
    return errors;
  // A started task that stops gives up its claim (rule 11.14); one labeled
  // again keeps it for the person to decide.
  for (const id of held.keys()) {
    const task = have.get(id),
      repository = task?.labeledPull?.repository;
    if (
      repository &&
      github.deleteBranch &&
      task?.decision !== held.get(id) &&
      !held.get(id)?.includes("labeled again")
    )
      await deleteOwnClaim(store, github as ClaimGitHub, repository, id).catch(
        () => false,
      );
  }
  store.mutate("Read labeled pull requests", (data) => {
    const complete = data.statuses.find((status) => status.complete)?.id,
      replaced = new Set([...gone, ...put.map((task) => task.id)]);
    data.tasks = data.tasks.filter((task) => !replaced.has(task.id));
    data.tasks.push(...put);
    for (const task of data.tasks) {
      if (!task.labeledPull) continue;
      if (done.has(task.id) && complete && !statusComplete(data, task.status)) {
        task.status = complete;
        delete task.decision;
        task.updatedAt = now;
      }
      const hold = held.get(task.id) ?? waits.get(task.id);
      if (
        hold &&
        task.decision !== hold &&
        !statusComplete(data, task.status)
      ) {
        task.decision = hold;
        task.updatedAt = now;
      }
    }
  });
  // A task started again on a new label begins with no attempts, and the
  // old attempts' sessions go too, so no late report is recorded again.
  const restarted = new Set(
    put.map((task) => task.id).filter((id) => started.has(id)),
  );
  if (restarted.size)
    store.transaction(() => {
      for (const id of restarted) store.remove("task_deliveries", id);
      for (const binding of store.list<{ id: string; taskId?: string }>(
        "session_bindings",
      ))
        if (restarted.has(String(binding.taskId)))
          store.remove("session_bindings", binding.id);
      // Their start requests go too. A new attempt 1 has the same request
      // ID as the old one, so a request left `bound` would swallow the new
      // start and the task would never run again.
      for (const row of store.list<{ id: string; request?: { task?: string } }>(
        "session_requests",
      ))
        if (restarted.has(String(row.request?.task)))
          store.remove("session_requests", row.id);
    });
  return errors;
}

// Why landing must not merge `task`'s pull request at `candidate` (rule
// 11.13), or null. The pull request is read again now.
export async function labeledPullRefusal(
  store: Store,
  github: PullReads,
  task: Pick<Task, "labeledPull" | "approvedSource"> | null | undefined,
  candidate: string,
  login?: string | null,
) {
  const kept = task?.labeledPull;
  if (!kept?.repository || !kept.number) return "it names no pull request";
  if (!github.pullRequest) return "Avoozl cannot read the pull request";
  const repository = store
    .list<Repository>("repositories")
    .find((r) => lower(r.github) === lower(kept.repository));
  if (!repository) return "its repository is not in this workspace";
  const pull = await github.pullRequest(kept.repository, kept.number),
    facts = await pullFacts(github, kept.repository, [kept.number]),
    me = lower(login ?? (await personOf(github, kept.repository))),
    verdict = await readOne(
      github,
      repository,
      pull ?? { number: kept.number },
      facts.get(kept.number),
      me,
      permissionOf(github, kept.repository),
      [...(kept.pushed ?? []), candidate],
    );
  if ("reason" in verdict) return verdict.reason;
  if (verdict.event.id !== kept.event?.id)
    return "it was labeled again after its work started";
  if (verdict.head !== kept.head.sha) return "its authorized head changed";
  if (pull?.head?.sha !== candidate)
    return "its head is not the head Avoozl checked";
  if (pinnedPull(pull, kept.head.sha).hash !== task?.approvedSource?.hash)
    return "its text is not the text its work was for";
  return null;
}

// Records a head Avoozl pushed to a labeled pull request's head branch, so
// the next read accepts that push as its own (rule 11.6).
export function recordPushed(store: Store, id: string, head: string) {
  const task = store.read().tasks.find((t) => t.id === id);
  if (!task?.labeledPull || task.labeledPull.pushed?.includes(head)) return;
  store.mutate("Record a labeled pull request push", (data) => {
    const found = data.tasks.find((t) => t.id === id);
    if (!found?.labeledPull) return;
    found.labeledPull.pushed = [...(found.labeledPull.pushed ?? []), head];
  });
}

// A person's Run anyway (§D2): the held task runs this exact head.
export function runAnyway(
  store: Store,
  input: { taskId?: unknown; head?: unknown },
) {
  const id = String(input.taskId ?? ""),
    head = String(input.head ?? ""),
    task = store.read().tasks.find((t) => t.id === id);
  if (!task?.labeledPull)
    return { ok: false, error: `${id} is not a labeled pull request's task.` };
  if (head !== task.labeledPull.head.sha)
    return {
      ok: false,
      error: `${id}'s authorized head is ${task.labeledPull.head.sha}, not ${head}.`,
    };
  store.mutate(`Run ${id} anyway`, (data) => {
    const found = data.tasks.find((t) => t.id === id);
    if (!found?.labeledPull) return;
    found.labeledPull.runAnyway = head;
    delete found.labeledPull.gate;
    delete found.decision;
    found.updatedAt = new Date().toISOString();
  });
  return { ok: true, taskId: id, head };
}
