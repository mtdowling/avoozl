// Early review (pf-6.3, PF11, PF12, feedback routing §D12 and §D13): each
// tick pushes the newest pending checkpoint of a task this runner holds the
// lease of, and opens the task's one draft pull request or edits its body.
// A refused checkpoint pushes, opens and edits nothing, and its findings go
// to the worker at its next safe turn.
//
// shortcut: the pull request's base is the repository's base branch, as the
// landing queue's is, not rule 14.1's integration branch; upgrade with
// landing when it opens pull requests to integration branches.
import { ContentRefusal, enforce } from "../content/content-rules.ts";
import {
  type Checkpoint,
  acceptanceList,
  allCheckpoints,
  CHECKPOINT_TABLE,
  listCheckpoints,
} from "../delivery/checkpoints.ts";
import { baseRef, git, type Repository } from "../git/git.ts";
import { asJob } from "../github/github-jobs.ts";
import { enqueueSessionRequests } from "../sessions/session-requests.ts";
import { publicTaskName } from "../specs/spec-scheduler.ts";
import { specIssueLines } from "../specs/spec-publication.ts";
import type { Store } from "../store/store.ts";
import type { Notice } from "../tick/notifications.ts";
import { claimOf } from "../workers/claims.ts";
import { taskRepository } from "../../work-model.ts";
import { workerOf } from "./landing-conflicts.ts";
import { commitSubject } from "./landing-config.ts";
import { landingTitle } from "./landing-pulls.ts";
import { type EarlyBodyInput, earlyBody, readEarlyBody } from "./early-body.ts";
import { privacyScan, pushHead } from "./push-head.ts";
import { registryOf } from "./pr-landing.ts";

// The GitHub calls early review makes.
export interface EarlyGitHub {
  pullRequestHeads(
    repository: string,
    branches: string[],
  ): Promise<Record<string, { number: number; url?: string | null } | null>>;
  pullRequest(
    repository: string,
    number: number,
  ): Promise<{
    state?: string;
    body?: string | null;
    merged_at?: string | null;
    merged_by?: { login?: string } | null;
    html_url?: string;
    head?: { sha?: string };
  } | null>;
  createPullRequest(
    repository: string,
    input: Record<string, unknown>,
  ): Promise<{ number: number; html_url?: string }>;
  updatePullRequest(
    repository: string,
    number: number,
    input: { body: string },
  ): Promise<unknown>;
  listPullRequests?(
    repository: string,
    query: { state?: string; head?: string },
  ): Promise<{ number: number; html_url?: string }[]>;
  issue?(
    repository: string,
    number: number,
  ): Promise<{ closed_by?: { login?: string } | null } | null>;
}

// A task's early review pull request, kept beside its checkpoints.
export type EarlyPull = {
  id: string;
  taskId: string;
  number: number;
  url?: string | null;
  // Set once a person closed it: Avoozl opens no other (PF12.6).
  closedBy?: string | null;
  closedAt?: string;
};
const pullId = (taskId: string) => `${taskId}#pr`;
export const earlyPull = (store: Store, taskId: string) =>
  store.get<EarlyPull>(CHECKPOINT_TABLE, pullId(taskId));

// A message to a worker chat.
interface Message {
  slot: string;
  task: string;
  text: string;
}
type Hit = { target: string; line?: number; rule: string };
export interface EarlyOptions {
  github?: EarlyGitHub | null;
  workspaceRoot?: string | null;
  env?: NodeJS.ProcessEnv;
  machine?: { hostname?: string; username?: string } | null;
  configFile?: string;
  // The content scan of a push, replaced by a test or the workflow kit.
  scan?: typeof privacyScan;
  now?: number;
}

// One finding as a worker reads it: its place and its rule, never the text.
function findingLine({ target, line, rule }: Hit) {
  if (target.startsWith("commit:"))
    return `commit ${target.slice("commit:".length)} message: rule ${rule}`;
  if (target.startsWith("ref:")) return `branch name: rule ${rule}`;
  if (target === "title") return `pull request title: rule ${rule}`;
  const place = target === "body" ? "pull request body" : target;
  return `${place}${line ? ` line ${line}` : ""}: rule ${rule}`;
}

// The task, its repository and its branch, or null when early review does
// not take this task: not in `pr` mode, no early review, or not running.
function subject(store: Store, taskId: string) {
  const task = store.read().tasks.find((candidate) => candidate.id === taskId),
    repository = task
      ? store.get<
          Repository & { earlyReview?: boolean; commitPrefix?: string }
        >("repositories", taskRepository(task) || "")
      : null,
    worktree = store.get<{ branch?: string }>("task_worktrees", taskId),
    delivery = store.get<{ state?: string }>("task_deliveries", taskId);
  if (
    !task ||
    !repository?.github ||
    repository.landing !== "pr" ||
    repository.earlyReview !== true ||
    !worktree?.branch ||
    delivery?.state !== "running"
  )
    return null;
  return { task, repository, github: repository.github, worktree };
}

// The pull request's title, branch and body input for a checkpoint.
export function pullText(
  store: Store,
  {
    task,
    github,
    worktree,
    row,
    workspaceRoot,
    commitPrefix,
    done = false,
  }: {
    task: NonNullable<ReturnType<typeof subject>>["task"];
    github: string;
    worktree: { branch?: string };
    row: Pick<
      Checkpoint,
      "number" | "commit" | "ready" | "underway" | "criteria"
    >;
    workspaceRoot?: string | null;
    commitPrefix?: string;
    done?: boolean;
  },
) {
  const named = publicTaskName(store, {
      workspaceRoot,
      planId: task.planId,
      taskId: task.id,
      repository: github,
    }),
    title = commitSubject(
      commitPrefix,
      landingTitle(
        {
          key: task.id,
          tasks: [{ task: task.id, ...(named ? { public: named } : {}) }],
        },
        store,
      ),
    ),
    input: EarlyBodyInput = {
      name: named ?? `${task.planId ?? "task"}/${task.id}`,
      title: named ? "" : (task.title ?? task.id),
      number: row.number,
      commit: row.commit,
      ready: row.ready,
      underway: row.underway,
      acceptance: acceptanceList(task as { acceptance?: unknown }),
      criteria: row.criteria,
      closes: [
        ...(task.labeledIssue ? [`Closes #${task.labeledIssue.number}`] : []),
        ...specIssueLines(store, [task.id], github),
      ],
      done,
    };
  if (named) input.title = named;
  return {
    title,
    input,
    branch: named ? `avoozl/${named}` : String(worktree.branch),
  };
}

// The content rules at the `github` boundary over the title and body.
function checkText(
  store: Store,
  github: string,
  taskId: string,
  title: string,
  body: string,
) {
  try {
    enforce(
      store,
      {
        boundary: "github",
        repository: github,
        target: `pull:${taskId}`,
        added: [
          { target: "title", line: 1, text: title },
          ...body
            .split("\n")
            .map((text, i) => ({ target: "body", line: i + 1, text })),
        ],
      },
      { mode: "refuse", taskId },
    );
    return [];
  } catch (error) {
    if (error instanceof ContentRefusal)
      return error.findings.map(
        ({ target, line, rule }): Hit => ({ target, line, rule }),
      );
    throw error;
  }
}

const refused = (
  store: Store,
  row: Checkpoint,
  reason: string,
  findings: Hit[] = [],
) =>
  store.put<Checkpoint>(CHECKPOINT_TABLE, {
    ...row,
    state: "refused",
    reason,
    findings,
  });

// One task's newest pending checkpoint, as D12 orders the steps.
async function takeOne(
  store: Store,
  options: EarlyOptions & { github: EarlyGitHub },
  taskId: string,
  pending: Checkpoint[],
) {
  const found = subject(store, taskId);
  if (!found) return;
  const { task, repository, github: target, worktree } = found,
    claim = claimOf(store, target, taskId);
  // Only the holder of the newest lease pushes (rule 15.3).
  if (claim && !claim.own) return;
  const newest = pending[pending.length - 1],
    { env, machine, configFile, workspaceRoot, scan } = options;
  for (const older of pending.slice(0, -1))
    store.put<Checkpoint>(CHECKPOINT_TABLE, {
      ...older,
      state: "pushed",
      reason: "superseded",
    });
  const github = options.github,
    base = repository.baseBranch || "main",
    text = pullText(store, {
      task,
      github: target,
      worktree,
      row: newest,
      workspaceRoot,
      commitPrefix: repository.commitPrefix,
    }),
    { branch } = text;
  // The open pull request comes from the one read D2 already makes; a
  // closed one is read by its number.
  let known = earlyPull(store, taskId),
    open = (await github.pullRequestHeads(target, [branch]))[branch] ?? null;
  if (!open && known && known.closedAt === undefined) {
    const pull = await github.pullRequest(target, known.number);
    if (pull?.state === "closed")
      known = store.put<EarlyPull>(CHECKPOINT_TABLE, {
        ...known,
        closedBy:
          pull.merged_by?.login ??
          (await github.issue?.(target, known.number))?.closed_by?.login ??
          null,
        closedAt: new Date(options.now ?? Date.now()).toISOString(),
      });
    else if (pull?.state === "open") open = { number: known.number };
  }
  const closed = Boolean(known?.closedAt),
    current =
      open && !closed
        ? ((await github.pullRequest(target, open.number))?.body ?? "")
        : null,
    body = earlyBody(text.input, current);
  // Before any write: the title and body under the content rules.
  const textHits = checkText(store, target, taskId, text.title, body);
  if (textHits.length) {
    refused(
      store,
      newest,
      "content rules refused the pull request text",
      textHits,
    );
    return;
  }
  const registry = await registryOf(repository),
    since = await git(repository.root, [
      "rev-parse",
      await baseRef(repository.root, base),
    ]);
  try {
    await pushHead(
      repository.root,
      { repository: target, branch, commit: newest.commit },
      registry,
      { since, env, machine, configFile, store, scan: scan ?? privacyScan },
    );
  } catch (error) {
    const failure = error as Error & {
      status?: number;
      hits?: Hit[];
      findings?: Hit[];
    };
    if (failure.status === 422 && (failure.hits || failure.findings))
      return void refused(
        store,
        newest,
        "content rules refused the push",
        (failure.hits ?? failure.findings ?? []).map(
          ({ target: place, line, rule }): Hit => ({
            target: place,
            line,
            rule,
          }),
        ),
      );
    // Another runner holds the lease now: this one pushes nothing.
    if (failure.status === 409 && /newer lease/.test(failure.message)) return;
    if (failure.status === 409)
      return void refused(store, newest, "the claim branch moved");
    throw error;
  }
  // The pull request: opened once, then edited in place. A closed one is
  // left closed (PF12.6).
  let pull: { number: number; url?: string | null } | null = null;
  if (!closed) {
    if (open) {
      if (body !== current)
        await asJob("land", github).updatePullRequest(target, open.number, {
          body,
        });
      pull = open;
    } else {
      const created = await asJob("land", github).createPullRequest(target, {
        title: text.title,
        head: branch,
        base,
        draft: true,
        body,
      });
      pull = { number: created.number, url: created.html_url ?? null };
    }
    store.put<EarlyPull>(CHECKPOINT_TABLE, {
      id: pullId(taskId),
      taskId,
      number: pull.number,
      url: pull.url ?? known?.url ?? null,
    });
  }
  store.put<Checkpoint>(CHECKPOINT_TABLE, {
    ...newest,
    state: "pushed",
    reason: null,
    ...(pull ? { pr: pull } : {}),
  });
}

// What the task drawer shows of a task's early review (PF12.6): its pull
// request, who closed it, and each checkpoint's number, commit and state,
// with a refused one's rules (place and rule, never the matched text). Null
// when the task has none.
export function earlyReviewShown(store: Store, taskId: string) {
  const checkpoints = listCheckpoints(store, taskId),
    pull = earlyPull(store, taskId);
  if (!checkpoints.length && !pull) return null;
  return {
    pull: pull
      ? {
          number: pull.number,
          url: pull.url ?? null,
          closedBy: pull.closedAt ? (pull.closedBy ?? null) : undefined,
          closed: Boolean(pull.closedAt),
        }
      : null,
    checkpoints: checkpoints.map((row) => ({
      number: row.number,
      commit: row.commit,
      state: row.state,
      reason: row.reason,
      ready: row.ready,
      underway: row.underway,
      criteria: row.criteria,
      rules: (row.findings ?? []).map(findingLine),
      error: row.error ?? null,
      at: row.at,
    })),
  };
}

// The body a done task's early review pull request gets (D14): the newest
// pushed checkpoint's text with "The task is done." and no acceptance marks,
// and `current` after the marker kept. Null when the task has no pushed
// checkpoint to write it from.
export function doneBody(
  store: Store,
  taskId: string,
  current: string | null,
  workspaceRoot?: string | null,
) {
  const task = store.read().tasks.find((candidate) => candidate.id === taskId),
    repository = task
      ? store.get<Repository & { commitPrefix?: string }>(
          "repositories",
          taskRepository(task) || "",
        )
      : null,
    worktree = store.get<{ branch?: string }>("task_worktrees", taskId),
    row = listCheckpoints(store, taskId)
      .filter((point) => point.state === "pushed" && point.reason === null)
      .at(-1);
  if (!task || !repository?.github || !worktree || !row) return null;
  return earlyBody(
    pullText(store, {
      task,
      github: repository.github,
      worktree,
      row,
      workspaceRoot,
      commitPrefix: repository.commitPrefix,
      done: true,
    }).input,
    current,
  );
}

// Each tick's step: push each task's newest pending checkpoint, then tell
// each worker whose checkpoint was refused. A task whose lease this runner
// does not hold, a full pacer or a GitHub error leaves its row `pending`.
export async function takeCheckpoints(
  store: Store,
  options: EarlyOptions = {},
) {
  const notify: Notice[] = [],
    github = options.github;
  if (!github) return { notify, messages: [] as Message[] };
  const byTask = new Map<string, Checkpoint[]>();
  for (const row of allCheckpoints(store))
    if (row.state === "pending")
      byTask.set(row.taskId, [...(byTask.get(row.taskId) ?? []), row]);
  for (const [taskId, rows] of byTask) {
    const pending = rows.sort((a, b) => a.number - b.number);
    try {
      await takeOne(store, { ...options, github }, taskId, pending);
    } catch (thrown) {
      const error = thrown as Error & { paced?: boolean };
      // A full pacer is no error: the next tick takes the row again.
      if (error.paced) continue;
      const newest = pending[pending.length - 1];
      store.put(CHECKPOINT_TABLE, { ...newest, error: error.message });
    }
  }
  return { notify, messages: tellRefusals(store) };
}

const ENDED = new Set(["closed", "lost", "gone"]);

// One message per task for its newest refused checkpoint not yet told, at a
// safe turn: an idle chat gets a tick message, a `process` child a `send`
// request. A worker that is busy or gone is told on a later tick.
export function tellRefusals(store: Store) {
  const messages: Message[] = [],
    byTask = new Map<string, Checkpoint[]>();
  for (const row of allCheckpoints(store))
    if (row.state === "refused" && !row.told)
      byTask.set(row.taskId, [...(byTask.get(row.taskId) ?? []), row]);
  for (const [taskId, rows] of byTask) {
    const row = rows.sort((a, b) => a.number - b.number).at(-1) as Checkpoint,
      worker = workerOf(store, taskId);
    if (
      !worker ||
      worker.id !== worker.slot ||
      ENDED.has(String(worker.status))
    )
      continue;
    const text = [
      `Avoozl task ${taskId}: checkpoint ${row.number} was not published.`,
      ...(row.findings?.length
        ? row.findings.map(findingLine)
        : [`${row.reason ?? "It was refused."}`]),
      "Remove these from the work, commit, and report a checkpoint again.",
    ].join("\n");
    if (worker.executor === "process")
      enqueueSessionRequests(store, {
        sends: [
          {
            id: `send:checkpoint-refused:${taskId}:${row.number}`,
            executor: "process",
            slot: worker.slot,
            task: taskId,
            role: worker.role,
            text,
          },
        ],
      });
    else if (worker.status === "idle")
      messages.push({ slot: worker.slot, task: taskId, text });
    else continue;
    store.transaction(() => {
      for (const told of rows)
        store.put<Checkpoint>(CHECKPOINT_TABLE, { ...told, told: true });
    });
  }
  return messages;
}

// After `avoozl rebuild` read the claims: each own claim whose early review
// pull request is open gets its newest pushed checkpoint again, from the
// body's `Checkpoint N, commit C` line. Older checkpoints are not restored.
// Returns the task IDs restored.
export async function restoreCheckpoints(
  store: Store,
  github: EarlyGitHub | null | undefined,
  claims: { repository: string; task: string; branch: string }[],
) {
  const restored: string[] = [];
  if (!github) return restored;
  const tasks = new Set(store.read().tasks.map((task) => task.id));
  for (const claim of claims) {
    const taskId = claim.task;
    if (!tasks.has(taskId) || listCheckpoints(store, taskId).length) continue;
    // A read by REST: a rebuild writes nothing, and a GraphQL query would
    // look like a write to a proxy that counts them.
    const open = await github
      .listPullRequests?.(claim.repository, {
        state: "open",
        head: `${claim.repository.split("/")[0]}:${claim.branch}`,
      })
      .then((list) => list[0] ?? null)
      .catch(() => null);
    if (!open) continue;
    const pull = await github.pullRequest(claim.repository, open.number),
      read = readEarlyBody(pull?.body),
      sha = pull?.head?.sha;
    if (!read || !sha?.startsWith(read.short)) continue;
    store.transaction(() => {
      store.put<Checkpoint>(CHECKPOINT_TABLE, {
        id: `${taskId}#${read.number}`,
        taskId,
        attempt: 1,
        number: read.number,
        commit: sha,
        ready: read.ready,
        underway: read.underway,
        criteria: read.criteria,
        state: "pushed",
        reason: null,
        at: new Date().toISOString(),
        pr: { number: open.number, url: open.html_url ?? null },
      });
      store.put<EarlyPull>(CHECKPOINT_TABLE, {
        id: pullId(taskId),
        taskId,
        number: open.number,
        url: open.html_url ?? null,
      });
    });
    restored.push(taskId);
  }
  return restored;
}
