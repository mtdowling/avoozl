import { SPEC_NAME, specsPathProblem } from "./spec/specs-path.ts";
import type { CapSetting } from "./queue-cap.ts";
export interface Destination {
  repository: string;
  base: string;
  checks: string[];
  lenses?: string[]; // Omitted when empty, so older assignments still match.
  reviewers: string[];
  reviews: number;
  reviewRoles: Record<string, string[]>;
  landing: "auto" | "human";
  method: "merge" | "squash" | "rebase";
  shareTaskText: boolean;
  publishedHeads: string[];
  publication: "human" | "auto";
  /**
   * IS8.1: the task branch template, using `{spec}`, `{task}` and
   * `{login}`. Omitted means `avoozl/{spec}/{task}`.
   */
  branch?: string;
  /**
   * GP4: who must produce each named check. A check run counts only from
   * the GitHub App `app`, and a commit status only from the login
   * `creator`. A check with no entry counts from any producer.
   */
  checkSources?: Record<string, CheckSource>;
  /**
   * RL4.1: the most review rounds a task's worker gets. Omitted means
   * `defaultReviewRounds`, and 0 turns the cap off.
   */
  reviewRounds?: number;
  /** MQ16.1: whether a pass may jump a PR in the merge queue. Omitted means `auto`. */
  queueJump?: "auto" | "off";
  /**
   * MQ16.2: the waiting tasks that let a PR jump for `unblocks`. Omitted
   * means `defaultQueueJumpUnblocks`.
   */
  queueJumpUnblocks?: number;
  /**
   * MQ18.1: the most entries a pass lets into the base's merge queue:
   * `auto` measures it (MQ19), `off` holds nothing. Omitted means `auto`.
   */
  queueCap?: CapSetting;
  /**
   * MQ24.1: the fewest sibling lane PRs a pass folds into one train for the
   * base's merge queue. Omitted means `off`.
   */
  queueTrain?: number;
  /**
   * MT2.1: the most tasks one PR lands, the lead included. Omitted means
   * `defaultTasksPerPull`, and 1 turns sets off for the task (MT2.2).
   */
  tasksPerPull?: number;
}
/** An integration's final destination. */
export interface FinalDestination extends Destination {
  /** SI5.1: the verified task landings that start a round. */
  every?: number;
}
export const defaultReviewRounds = 3,
  defaultQueueJumpUnblocks = 3,
  defaultTasksPerPull = 8;
export type CheckSource = { app: number } | { creator: string };
/** GP9.2, GP9.5: the tracker's label names for spec issues and paused specs. */
export interface Labels {
  spec: string;
  paused: string;
}
export const defaultLabels: Labels = {
  spec: "spec:deliver",
  paused: "spec:paused",
};
function labels(v: unknown): Labels {
  const o = record(v ?? {});
  for (const key of Object.keys(o))
    if (key !== "spec" && key !== "paused")
      throw Error(`Unknown policy labels.${key}.`);
  const out = { ...defaultLabels, ...o } as Record<string, unknown>;
  for (const key of ["spec", "paused"]) {
    const name = out[key];
    // A comma would split the issues list's label filter.
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name !== name.trim() ||
      name.length > 50 ||
      name.includes(",")
    )
      throw Error(
        `Give labels.${key} a label name of up to 50 characters with no comma.`,
      );
  }
  if (
    (out.spec as string).toLowerCase() === (out.paused as string).toLowerCase()
  )
    throw Error("Give labels.spec and labels.paused different names.");
  return out as unknown as Labels;
}
/** PH1.1: the worker events a prompt hook can add text to, in entry order. */
export const promptEvents = [
  "start",
  "repair.checks",
  "repair.review",
  "repair.conflict",
  "repair.steer",
] as const;
export type PromptEvent = (typeof promptEvents)[number];
/** PH1.2: an event's tracker path, or `null` to turn the hook off there. */
export type Prompts = Partial<Record<PromptEvent, string | null>>;
/** A task's overrides of its destination. */
export type TaskPolicy = Partial<Destination> & { prompts?: Prompts };
/** §D6: a path a lens brief or a prompt hook can be read from. */
function trackerPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    !!path.trim() &&
    !path.startsWith("/") &&
    !path.split(/[\\/]/).includes("..")
  );
}
function prompts(v: unknown, at: string): Prompts {
  return Object.fromEntries(
    Object.entries(record(v)).map(([event, path]) => {
      if (!(promptEvents as readonly string[]).includes(event))
        throw Error(`Unknown prompt event ${event} in ${at}.`);
      if (path !== null && !trackerPath(path))
        throw Error(
          `Give prompt ${event} in ${at} a tracker path, or null to turn it off.`,
        );
      return [event, path];
    }),
  );
}
/** PJ1.1: the GitHub Projects boards a tracker keeps current. */
export interface Projects {
  /** The shared board's URL. */
  board: string;
  /** A root epic's name to its own board's URL. */
  epics: Record<string, string>;
  /** Whether a pass creates a board for an epic `epics` doesn't name. */
  epicBoards: boolean;
}
/** A user or organization project, as its URL names it. */
export interface Board {
  scope: "users" | "orgs";
  owner: string;
  number: number;
}
const boardUrl =
  /^https:\/\/github\.com\/(users|orgs)\/([a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38})\/projects\/([1-9]\d{0,8})$/i;
/** The project `url` names, or undefined when it names none. */
export function parseBoard(url: unknown): Board | undefined {
  const m = typeof url === "string" ? boardUrl.exec(url) : null;
  return m
    ? { scope: m[1] as Board["scope"], owner: m[2], number: Number(m[3]) }
    : undefined;
}
function board(url: unknown, where: string) {
  if (!parseBoard(url))
    throw Error(
      `Give ${where} a project URL, such as https://github.com/users/LOGIN/projects/1.`,
    );
  return url as string;
}
function projects(v: unknown): Projects {
  const o = record(v);
  for (const key of Object.keys(o))
    if (!["board", "epics", "epicBoards"].includes(key))
      throw Error(`Unknown policy projects.${key}.`);
  if (o.epicBoards !== undefined && typeof o.epicBoards !== "boolean")
    throw Error("projects.epicBoards must be a boolean.");
  const epics = Object.fromEntries(
    Object.entries(record(o.epics ?? {})).map(([name, url]) => {
      if (!SPEC_NAME.test(name))
        throw Error(`projects.epics names ${name}, which isn't an epic name.`);
      return [name, board(url, `projects.epics.${name}`)];
    }),
  );
  return {
    board: board(o.board, "projects.board"),
    epics,
    epicBoards: o.epicBoards !== false,
  };
}
/**
 * PJ1.1: refuses a `projects.epics` key that isn't one of `roots`, the
 * tracker's root epics.
 */
export function checkProjectEpics(p: Policy, roots: string[]) {
  for (const name of Object.keys(p.projects?.epics ?? {}))
    if (!roots.includes(name))
      throw Error(
        `projects.epics names ${name}, which isn't a root epic in the tracker.`,
      );
}
export interface Policy {
  /** The spec issue and pause labels, defaulting to `defaultLabels`. */
  labels: Labels;
  /** PJ1.2: omitted turns Projects sync off. */
  projects?: Projects;
  progress: "worker" | "pull";
  specsPath: string;
  specsBranch: string;
  approvers: string[]; // Optional signers of manual tasks only.
  lenses: Record<string, string>; // Lens ID to its brief's tracker path.
  /** PH1.1: the policy's prompt hooks. */
  prompts: Prompts;
  /**
   * PH1.2: each destination's prompt hooks, by alias. They stay out of
   * `Destination`, so no hook path reaches a stored assignment (PH3.6).
   */
  repositoryPrompts: Record<string, Prompts>;
  runner: string;
  repositories: Record<string, Destination>;
  /** Destination aliases whose squash PRs are updated by the Actions workflow. */
  workflowBranchUpdates?: string[];
  /** The gate App's bot login, such as `avoozl-gate[bot]`. */
  gateApp?: string;
  /** GP9.2: the workflow, not the pass, opens spec issues. */
  workflowSpecIssues?: boolean;
  tasks: Record<string, TaskPolicy>;
  integrations: Record<string, FinalDestination>;
  publicationTask?: string;
  sweepMinutes: number;
  maxClaims: number;
  reminderMinutes: number;
  baselineMinutes?: number;
  unattended: boolean;
}
const lensId = /^[a-z\d][a-z\d_.-]*$/i;
/** The status context a lens reports. */
export const lensCheck = (id: string) => `avoozl/lens/${id}`;
/** The checks a head needs: the configured ones, then one per lens. */
export function requiredChecks(d: Destination) {
  return [...d.checks, ...(d.lenses ?? []).map(lensCheck)];
}
const repoName = /^[a-z\d_.-]+\/[a-z\d_.-]+$/i;
export function repository(value: unknown): string {
  if (
    typeof value !== "string" ||
    !repoName.test(value) ||
    value.split("/").some((s) => s === "." || s === "..")
  )
    throw Error("Expected a GitHub owner/repository.");
  return value;
}
function record(v: unknown): Record<string, unknown> {
  if (!v || Array.isArray(v) || typeof v !== "object")
    throw Error("Expected a policy object.");
  return v as Record<string, unknown>;
}
function strings(v: unknown): string[] {
  if (!Array.isArray(v) || v.some((s) => typeof s !== "string" || !s.trim()))
    throw Error("Expected a list of nonempty policy strings.");
  return [...new Set(v as string[])];
}
function integer(v: unknown, min: number) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min)
    throw Error(`Expected a policy integer of at least ${min}.`);
  return v;
}
/** Whether `v` is a branch name Git accepts, within a safe character set. */
export function isBranch(v: unknown): v is string {
  return (
    typeof v === "string" &&
    /^[a-z\d][a-z\d._/-]*$/i.test(v) &&
    !/\.\.|\/\.|\/\/|\.lock(?:\/|$)|[/.]$/.test(v)
  );
}
function branch(v: unknown) {
  if (!isBranch(v)) throw Error("Invalid branch in toolkit policy.");
  return v;
}
// SK10.1: a key outside these fails to load.
const destinationKeys = [
  "repository",
  "base",
  "checks",
  "checkSources",
  "lenses",
  "reviewers",
  "reviews",
  "reviewRoles",
  "landing",
  "method",
  "branch",
  "shareTaskText",
  "publication",
  "publishedHeads",
  "reviewRounds",
  "queueJump",
  "queueJumpUnblocks",
  "queueCap",
  "queueTrain",
  "tasksPerPull",
  "prompts",
];
const policyKeys = [
  "specsPath",
  "progress",
  "specsBranch",
  "approvers",
  "labels",
  "projects",
  "lenses",
  "prompts",
  "runner",
  "repositories",
  "workflowBranchUpdates",
  "gateApp",
  "workflowSpecIssues",
  "integrations",
  "publicationTask",
  "tasks",
  "maxClaims",
  "sweepMinutes",
  "reminderMinutes",
  "baselineMinutes",
  "unattended",
  // A loaded policy loads again, though this is rebuilt from repositories.
  "repositoryPrompts",
];
function known(v: Record<string, unknown>, keys: string[], at: string) {
  for (const key of Object.keys(v))
    if (!keys.includes(key)) throw Error(`Unknown ${at} key ${key}.`);
}
function destination(v: Record<string, unknown>): Destination {
  known(v, destinationKeys, "destination");
  if (v.shareTaskText !== undefined && typeof v.shareTaskText !== "boolean")
    throw Error("shareTaskText must be a boolean.");
  const landing = v.landing ?? "human",
    method = v.method ?? "merge";
  if (landing !== "auto" && landing !== "human")
    throw Error("Expected human or auto landing.");
  if (method !== "merge" && method !== "squash" && method !== "rebase")
    throw Error("Set method to merge, squash or rebase.");
  const reviewRounds = integer(v.reviewRounds ?? defaultReviewRounds, 0);
  const queueJump = v.queueJump ?? "auto";
  if (queueJump !== "auto" && queueJump !== "off")
    throw Error("Set queueJump to auto or off.");
  const queueJumpUnblocks = integer(
    v.queueJumpUnblocks ?? defaultQueueJumpUnblocks,
    1,
  );
  // MQ18.1: `auto`, `off` or a positive integer.
  const queueCap = v.queueCap ?? "auto";
  if (
    queueCap !== "auto" &&
    queueCap !== "off" &&
    !(Number.isSafeInteger(queueCap) && (queueCap as number) >= 1)
  )
    throw Error("Set queueCap to auto, off or a positive integer.");
  // MQ24.1: `off` or an integer of at least 2, and never with `rebase`,
  // since a train head holds merge commits (§D19).
  const queueTrain = v.queueTrain ?? "off";
  if (
    queueTrain !== "off" &&
    !(Number.isSafeInteger(queueTrain) && (queueTrain as number) >= 2)
  )
    throw Error("Set queueTrain to off or an integer of at least 2.");
  if (queueTrain !== "off" && method === "rebase")
    throw Error(
      "Set queueTrain to off on a rebase destination: a train head holds merge commits.",
    );
  // MT2.3: any other value fails to load.
  const tasksPerPull = integer(v.tasksPerPull ?? defaultTasksPerPull, 1);
  const publication = v.publication ?? "human";
  if (publication !== "human" && publication !== "auto")
    throw Error("Set publication to human or auto.");
  if (publication === "auto" && !strings(v.publishedHeads ?? []).length)
    throw Error("Name approved source repositories for automatic publication.");
  const checks = strings(v.checks),
    reviewers = strings(v.reviewers ?? []),
    reviews = integer(v.reviews ?? 1, 0),
    lenses = strings(v.lenses ?? []);
  if (!checks.length)
    throw Error("Name at least one independent check for each destination.");
  const checkSources = Object.fromEntries(
    Object.entries(record(v.checkSources ?? {})).map(([name, value]) => {
      const o = record(value),
        keys = Object.keys(o).join();
      if (![...checks, ...lenses.map(lensCheck)].includes(name))
        throw Error(
          `checkSources names ${name}, which isn't a required check.`,
        );
      if (keys === "app") return [name, { app: integer(o.app, 1) }];
      if (keys === "creator" && typeof o.creator === "string" && o.creator)
        return [name, { creator: o.creator.toLowerCase() }];
      throw Error(`Give check ${name} one source: an app ID or a creator.`);
    }),
  );
  if (reviewers.length && reviewers.length < reviews)
    throw Error("Too few eligible reviewers.");
  const reviewRoles = Object.fromEntries(
    Object.entries(record(v.reviewRoles ?? {})).map(([role, names]) => [
      role,
      strings(names).map((n) => n.toLowerCase()),
    ]),
  );
  const actors = Object.values(reviewRoles).flat();
  if (
    Object.values(reviewRoles).some((v) => !v.length) ||
    new Set(actors).size !== actors.length
  )
    throw Error("Give each required review role its own eligible reviewers.");
  return {
    reviewRoles,
    publication,
    shareTaskText: v.shareTaskText === true,
    publishedHeads: strings(v.publishedHeads ?? []).map(repository),
    repository: repository(v.repository),
    base: branch(v.base),
    checks,
    ...(lenses.length ? { lenses } : {}),
    reviewers,
    reviews,
    landing,
    method,
    ...(typeof v.branch === "string" ? { branch: v.branch } : {}),
    ...(Object.keys(checkSources).length ? { checkSources } : {}),
    ...(reviewRounds !== defaultReviewRounds ? { reviewRounds } : {}),
    ...(queueJump === "off" ? { queueJump } : {}),
    ...(queueJumpUnblocks !== defaultQueueJumpUnblocks
      ? { queueJumpUnblocks }
      : {}),
    ...(queueCap !== "auto" ? { queueCap: queueCap as CapSetting } : {}),
    ...(queueTrain !== "off" ? { queueTrain: queueTrain as number } : {}),
    ...(tasksPerPull !== defaultTasksPerPull ? { tasksPerPull } : {}),
  };
}
export function policy(input: unknown): Policy {
  const p = record(input);
  known(p, policyKeys, "policy");
  const specsPath = String(p.specsPath ?? ".kiro/specs"),
    problem = specsPathProblem(specsPath);
  if (problem) throw Error(problem);
  const progress = p.progress ?? "worker";
  if (progress !== "worker" && progress !== "pull")
    throw Error("Set progress to worker or pull.");
  const repos = Object.fromEntries(
    Object.entries(record(p.repositories)).map(([k, v]) => [
      k,
      destination(record(v)),
    ]),
  );
  if (!Object.keys(repos).length)
    throw Error("Configure a destination repository.");
  const workflowBranchUpdates = strings(p.workflowBranchUpdates ?? []);
  for (const key of workflowBranchUpdates)
    if (!Object.hasOwn(repos, key))
      throw Error(`Unknown branch update destination ${key}.`);
  if (p.gateApp !== undefined && typeof p.gateApp !== "string")
    throw Error("Name the gate App's bot login in gateApp.");
  if (
    p.workflowSpecIssues !== undefined &&
    typeof p.workflowSpecIssues !== "boolean"
  )
    throw Error("Expected boolean workflowSpecIssues.");
  if (p.workflowSpecIssues && !p.gateApp)
    throw Error("Set gateApp before workflowSpecIssues.");
  const approvers = strings(p.approvers ?? []);
  if (
    (p.runner !== undefined || p.unattended === true) &&
    (typeof p.runner !== "string" || !p.runner.trim())
  )
    throw Error("Configure the repository runner login.");
  const tasks = Object.fromEntries(
    Object.entries(record(p.tasks ?? {})).map(([k, v]) => {
      const o = record(v);
      for (const key of Object.keys(o))
        if (
          ![
            "reviews",
            "reviewers",
            "reviewRoles",
            "checks",
            "lenses",
            "landing",
            "reviewRounds",
            "tasksPerPull",
            "prompts",
          ].includes(key)
        )
          throw Error(`Unknown task policy ${key}.`);
      // MT2.3: a task's own value fails to load as a destination's does.
      if (o.tasksPerPull !== undefined) integer(o.tasksPerPull, 1);
      if (o.prompts !== undefined)
        return [k, { ...o, prompts: prompts(o.prompts, `tasks.${k}`) }];
      return [k, o];
    }),
  );
  const repositoryPrompts = Object.fromEntries(
    Object.entries(record(p.repositories)).flatMap(([k, v]) => {
      const hooks = record(v).prompts;
      return hooks === undefined
        ? []
        : [[k, prompts(hooks, `repositories.${k}`)]];
    }),
  );
  const integrations = Object.fromEntries(
    Object.entries(record(p.integrations ?? {})).map(([k, value]) => {
      if (!Object.hasOwn(repos, k))
        throw Error(`Unknown integration destination ${k}.`);
      // PH1.2: an integration takes its destination's hooks.
      if (Object.hasOwn(record(value), "prompts"))
        throw Error(
          `Set prompts on repositories.${k}, not on its integration.`,
        );
      const { every, ...fields } = record(value),
        final: FinalDestination = destination({
          ...record(record(p.repositories)[k]),
          ...fields,
        });
      const same =
        final.repository.toLowerCase() === repos[k].repository.toLowerCase();
      if (same && final.base === repos[k].base)
        throw Error("The final and integration branches must differ.");
      // SI5.1: rounds land a same-repository integration by merge commits.
      if (every !== undefined) {
        final.every = integer(every, 1);
        if (!same) throw Error(`Remove every from shadow integration ${k}.`);
        if (final.method !== "merge")
          throw Error(`Set integrations.${k}.method to merge to use every.`);
      }
      return [k, final];
    }),
  );
  const lenses = Object.fromEntries(
    Object.entries(record(p.lenses ?? {})).map(([id, path]) => {
      if (!lensId.test(id)) throw Error(`Invalid lens ID ${id}.`);
      if (!trackerPath(path))
        throw Error(`Give lens ${id} the tracker path of its brief.`);
      return [id, path];
    }),
  );
  for (const d of [
    ...Object.values(repos),
    ...Object.values(integrations),
    ...Object.values(tasks).map((t) => ({ lenses: strings(t.lenses ?? []) })),
  ])
    for (const id of d.lenses ?? [])
      if (!Object.hasOwn(lenses, id)) throw Error(`Unknown lens ${id}.`);
  if (
    p.publicationTask !== undefined &&
    (typeof p.publicationTask !== "string" || !p.publicationTask)
  )
    throw Error("Name a manual publication task.");
  if (p.unattended !== undefined && typeof p.unattended !== "boolean")
    throw Error("Expected boolean unattended.");
  return {
    labels: labels(p.labels),
    ...(p.projects === undefined ? {} : { projects: projects(p.projects) }),
    specsPath,
    progress,
    specsBranch: branch(p.specsBranch),
    approvers,
    lenses,
    prompts: prompts(p.prompts ?? {}, "the policy"),
    repositoryPrompts,
    runner: typeof p.runner === "string" ? p.runner : "",
    repositories: repos,
    ...(workflowBranchUpdates.length ? { workflowBranchUpdates } : {}),
    ...(p.gateApp ? { gateApp: p.gateApp as string } : {}),
    ...(p.workflowSpecIssues ? { workflowSpecIssues: true } : {}),
    integrations,
    publicationTask: p.publicationTask as string | undefined,
    tasks,
    maxClaims: integer(p.maxClaims ?? 4, 1),
    sweepMinutes: integer(p.sweepMinutes ?? 5, 1),
    reminderMinutes: integer(p.reminderMinutes ?? 1440, 1),
    baselineMinutes:
      p.baselineMinutes === undefined
        ? undefined
        : integer(p.baselineMinutes, 1),
    unattended: p.unattended === true,
  };
}
function destinationKey(p: Policy, id: string, repo?: string) {
  const key =
    repo ??
    (Object.keys(p.repositories).length === 1
      ? Object.keys(p.repositories)[0]
      : "");
  if (!Object.hasOwn(p.repositories, key))
    throw Error(`No destination configured for ${id} (${key}).`);
  return key;
}
/**
 * PH1.2, §D4: task `id`'s hook path for each event, in `promptEvents`
 * order. A task's path replaces its destination's, which replaces the
 * policy's, and a `null` turns the event off.
 */
export function promptPaths(p: Policy, id: string, repo?: string) {
  const key = destinationKey(p, id, repo),
    levels: Prompts = {
      ...p.prompts,
      ...(Object.hasOwn(p.repositoryPrompts, key)
        ? p.repositoryPrompts[key]
        : {}),
      ...(Object.hasOwn(p.tasks, id) ? p.tasks[id].prompts : {}),
    };
  return promptEvents.flatMap((event) => {
    const path = levels[event];
    return typeof path === "string" ? [{ event, path }] : [];
  });
}
export function target(p: Policy, id: string, repo?: string) {
  const key = destinationKey(p, id, repo);
  return destination({
    ...p.repositories[key],
    ...(Object.hasOwn(p.tasks, id) ? p.tasks[id] : {}),
  });
}
