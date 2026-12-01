// Make the GitHub issues (Requirement 102.1-102.2, 115.7). The tick
// publishes a spec an approval adopted (publishApproved, workflow v1 rule
// 8.1); `avoozl spec publish` is a person's retry. One issue for the spec and
// one for its epic; the spec issue is made under its epic's issue when GitHub
// allows the link. An issue the workspace already holds for the spec or epic
// (a plan or epic issue from projection) is reused, so the assignee read
// from it stays. Publishing again writes nothing.
//
// shortcut: the home is the named or only configured repository.
import { statusComplete } from "../../query.ts";
import { taskDone } from "../../work-model.ts";
import { fail } from "../store/store.ts";
import { epicOfPlan } from "../epics/epics.ts";
import { asJob } from "../github/github-jobs.ts";
import { parseRepository, personOf } from "../github/github.ts";
import { noreplyLogin } from "../git/git-approvals.ts";
import { PERMISSIONS } from "../github/github-policy.ts";
import type { Store } from "../store/store.ts";
import type { PlanningIdentity } from "../github/github-marker.ts";

// An issue GitHub answers, as far as publication reads it.
export interface Issue {
  number: number;
  id?: unknown;
  node_id?: string;
  html_url?: string;
  state?: string;
  body?: string | null;
  pull_request?: unknown;
  author_association?: string;
  // The login that opened it, when the reader keeps it.
  author?: string;
  user?: { login?: string } | null;
}
// A configured GitHub repository.
type Config = { id: string; owner?: string; [key: string]: unknown };
// A stored issue receipt.
type Receipt = {
  id: string;
  level?: string;
  planId?: string;
  repository?: string;
  number?: number;
  nodeId?: string | null;
  url?: string | null;
  reused?: boolean;
  // The body Avoozl last wrote, and when it saw the spec done (rules 8.5,
  // 8.7), so an unchanged spec costs no GitHub call.
  body?: string;
  closedAt?: string;
};
type Plan = {
  id: string;
  spec?: string;
  title?: string;
  specFolder?: string;
  flat?: boolean;
  deletedAt?: string;
  approvalId?: string;
  context?: {
    newPlan?: { source?: { repository?: string; number?: unknown } };
  };
};
type Errors = { repository: string; error: string }[];
// The GitHub calls publication makes.
interface PublishGitHub {
  available?(value?: unknown): unknown;
  issue(config: Config, number: number): Promise<Issue | null>;
  createIssue(config: Config, issue: Record<string, unknown>): Promise<Issue>;
  listIssues?(repository: string, options: { state: string }): Promise<Issue[]>;
  permission?(
    repository: string | Config,
    login: string,
  ): Promise<{ permission?: string } | null>;
  updateIssue?(
    repository: string,
    number: number,
    patch: Record<string, unknown>,
  ): Promise<unknown>;
  commit(
    repository: string,
    sha: string,
  ): Promise<{ author?: { login?: string } } | null>;
  pullRequest(
    repository: string,
    number: unknown,
  ): Promise<{ assignees?: (string | { login?: string } | null)[] } | null>;
}
type Identity = Pick<PlanningIdentity, "mode" | "epicIssueType"> | null;

const receiptId = (level: string, id: string) => `github-parent:${level}:${id}`;
const lower = (value: unknown) => String(value ?? "").toLowerCase();

// An input issue may become a spec's journal home only in that home's own
// repository. The same repository has the same visibility.
const reusableInput = (
  input: { repository?: string; number?: unknown } | null | undefined,
  home: string,
): input is { repository: string; number: number } =>
  Boolean(input?.repository && home) &&
  Number.isInteger(input?.number) &&
  lower(input?.repository) === lower(home);

// The GitHub repositories a spec issue may live in: each one set up for
// issues (github_repositories) and each checkout's GitHub name, the same
// repositories the assignee rule (8.3) and readSpecIssues read.
function homes(store: Store): Config[] {
  const found = new Map<string, Config>();
  for (const entry of store.list<Config>("github_repositories"))
    found.set(lower(entry.id), entry);
  for (const { github } of store.list<{ github?: string | null }>(
    "repositories",
  ))
    if (github && !found.has(lower(github)))
      found.set(lower(github), parseRepository(github));
  return [...found.values()];
}

function homeRepository(
  store: Store,
  repository: string | null | undefined,
): Config {
  const configured = homes(store);
  const config = repository
    ? configured.find((entry) => lower(entry.id) === lower(repository))
    : configured.length === 1
      ? configured[0]
      : null;
  if (!config)
    return fail(
      repository
        ? `${repository} is not a configured repository.`
        : "Name the repository that holds this spec's issue.",
      400,
    );
  return config;
}

function remember(
  store: Store,
  level: string,
  id: string,
  config: { id: string },
  issue: Issue,
  extra: Record<string, unknown> = {},
) {
  const existing = store.get<Receipt>("receipts", receiptId(level, id));
  return store.put("receipts", {
    ...(existing || {}),
    id: receiptId(level, id),
    kind: "github-parent",
    level,
    parentId: id,
    repository: config.id,
    number: issue.number,
    nodeId: issue.node_id ?? null,
    databaseId: Number(issue.id) || null,
    url: issue.html_url ?? null,
    ...extra,
    updatedAt: new Date().toISOString(),
  });
}

// The hidden line that names the spec an issue is for (workflow rule 8.2):
// exactly `<!-- avoozl-spec:NAME -->`, so any runner finds the issue again.
// An epic's issue keeps its own mark.
const issueMark = (kind: string, id: string) =>
  kind === "spec"
    ? `<!-- avoozl-spec:${id} -->`
    : `<!-- avoozl:${kind} ${id} -->`;
const SPEC_MARK = /^<!-- avoozl-spec:([A-Za-z0-9._-]+) -->$/m;
const EPIC_MARK = /<!-- avoozl:epic ([A-Za-z0-9][A-Za-z0-9._-]{0,159}) -->/;

// Rule 8.2 over a repository's issues: each spec's issue is the oldest open
// issue by a writer whose body holds the spec's marker line; a newer open one
// for the same spec is a duplicate. Returns {specs: Map name -> issue,
// duplicates: [issue]}.
export function specIssuesOf(
  issues: Issue[] | null | undefined,
  isWriter: (issue: Issue) => boolean,
) {
  const specs = new Map<string, Issue>(),
    duplicates: Issue[] = [];
  for (const issue of [...(issues ?? [])].sort((a, b) => a.number - b.number)) {
    if (issue.state && issue.state !== "open") continue;
    if (issue.pull_request || !isWriter(issue)) continue;
    const name = SPEC_MARK.exec(issue.body ?? "")?.[1];
    if (!name) continue;
    if (specs.has(name)) duplicates.push(issue);
    else specs.set(name, issue);
  }
  return { specs, duplicates };
}

// Who counts as a writer (rule 8.2) is the author's real permission, read
// through `permission` (login -> role), which the caller caches per login
// for one pass. MEMBER and COLLABORATOR include read and triage, so they are
// read. OWNER is the repository's owner, an admin. NONE, CONTRIBUTOR and the
// first-time associations never have write, so those need no read.
const WRITERS = new Set<unknown>(
  PERMISSIONS.slice(PERMISSIONS.indexOf("write")),
);
const NOT_WRITERS = new Set([
  "NONE",
  "CONTRIBUTOR",
  "FIRST_TIMER",
  "FIRST_TIME_CONTRIBUTOR",
  "MANNEQUIN",
]);
export async function writerSpecIssues(
  issues: Issue[] | null | undefined,
  permission: (login: string) => Promise<unknown>,
) {
  const writers = new Set<Issue>();
  for (const issue of issues ?? []) {
    if (issue.pull_request || (issue.state && issue.state !== "open")) continue;
    if (!SPEC_MARK.test(issue.body ?? "")) continue;
    const association = String(issue.author_association ?? "").toUpperCase(),
      login = issue.user?.login ?? issue.author;
    if (association === "OWNER") writers.add(issue);
    else if (
      !NOT_WRITERS.has(association) &&
      login &&
      WRITERS.has(await permission(login))
    )
      writers.add(issue);
  }
  return specIssuesOf(issues, (issue) => writers.has(issue));
}

// A spec issue also links its spec on the specs branch and counts its open
// tasks (rule 8.5); `spec` is that {link, open}, absent for an epic.
const issueBody = (
  kind: string,
  id: string,
  spec?: { link: string; open: number },
) =>
  [
    `This ${kind}'s one assignee drives it in Avoozl. Reassign it to hand the ${kind} to someone else.`,
    "",
    ...(spec ? [`Spec: ${spec.link}`, `Open tasks: ${spec.open}`, ""] : []),
    "The design and the tasks stay in the spec's files.",
    "",
    issueMark(kind, id),
  ].join("\n");

// Each plan's task count and open count, manual tasks included.
function taskCounts(store: Store) {
  const data = store.read(),
    counts = new Map<string, { total: number; open: number }>();
  for (const task of data.tasks) {
    if (!task.planId) continue;
    const count = counts.get(task.planId) ?? { total: 0, open: 0 };
    count.total++;
    if (!taskDone(task, (status) => statusComplete(data, status))) count.open++;
    counts.set(task.planId, count);
  }
  return counts;
}

// A plan with tasks, every one of them done, needs no spec issue (rule 8.1).
const allDone = (count: { total: number; open: number } | undefined) =>
  Boolean(count?.total) && !count?.open;

// The Markdown link to a spec on its specs branch in `repository`: the
// spec's file for a single-file spec, its folder otherwise. `origin` is
// the GitHub host's web origin.
function specLink(
  plan: Plan,
  repository: string,
  branch: string,
  origin = "https://github.com",
) {
  const folder = plan.specFolder ?? "",
    file = plan.flat ? `${folder}${plan.spec}.md` : folder.replace(/\/$/, "");
  return `[${file}](${origin}/${repository}/${plan.flat ? "blob" : "tree"}/${branch}/${file})`;
}

const originOf = (url: string | null | undefined) => {
  try {
    return url ? new URL(url).origin : undefined;
  } catch {
    return undefined;
  }
};

// Read every open spec and epic issue back from its hidden line, in each
// repository with a GitHub name, and keep the oldest per spec by an author
// with write permission. A newer open issue for the same spec is a
// duplicate, and is closed (rule 8.2).
export async function readSpecIssues(
  store: Store,
  github: PublishGitHub | null | undefined,
) {
  const found: {
      level: string;
      id: string;
      repository: string;
      number: number;
    }[] = [],
    errors: Errors = [];
  const list = github?.listIssues?.bind(github);
  if (!github || !list) return { found, errors };
  for (const repository of store.list<{ id: string; github?: string | null }>(
    "repositories",
  )) {
    const name = repository.github;
    if (!name) continue;
    let issues: Issue[], specs: Map<string, Issue>, duplicates: Issue[];
    try {
      issues = await list(name, { state: "open" });
      // One permission read per author per pass; none reads as no writer.
      const roles = new Map<string, Promise<unknown>>();
      ({ specs, duplicates } = await writerSpecIssues(issues, (login) => {
        const key = lower(login);
        if (!roles.has(key))
          roles.set(
            key,
            Promise.resolve(github.permission?.(name, login)).then(
              (read) => read?.permission ?? "none",
            ),
          );
        return roles.get(key) as Promise<unknown>;
      }));
    } catch (error) {
      errors.push({ repository: name, error: (error as Error).message });
      continue;
    }
    const marked = [
      ...[...specs].map(([id, issue]) => ({ level: "plan", id, issue })),
      ...[...(issues ?? [])]
        .sort((a, b) => a.number - b.number)
        .flatMap((issue) => {
          const id = EPIC_MARK.exec(issue.body ?? "")?.[1];
          return id ? [{ level: "epic", id, issue }] : [];
        }),
    ];
    for (const issue of duplicates)
      if (github.updateIssue)
        try {
          await github.updateIssue(name, issue.number, {
            state: "closed",
          });
        } catch (error) {
          errors.push({ repository: name, error: (error as Error).message });
        }
    for (const { level, id, issue } of marked) {
      if (store.get<Receipt>("receipts", receiptId(level, id))?.number)
        continue;
      remember(
        store,
        level,
        id,
        { id: name },
        issue,
        level === "plan" ? { planId: id } : {},
      );
      found.push({
        level,
        id,
        repository: name,
        number: issue.number,
      });
    }
  }
  return { found, errors };
}

// Publishes one spec plan.
export async function publishSpec(
  store: Store,
  {
    github,
    identity,
    planId,
    repository,
    assignees = [],
    branch = "main",
  }: {
    github: PublishGitHub;
    identity: Identity;
    planId: unknown;
    repository?: unknown;
    assignees?: string[];
    // The specs branch the issue links the spec on (rule 8.5).
    branch?: string;
  },
) {
  const plan = store.get<Plan>("plans", planId);
  if (!plan) return fail("Plan not found.", 404);
  if (!plan.spec) fail("Only a spec plan has a spec issue.", 409);
  const count = taskCounts(store).get(plan.id);
  if (allDone(count))
    fail(`Every task of ${plan.spec} is done, so it needs no spec issue.`, 409);
  // A checkout with a GitHub name is on GitHub whatever the mode (8.3).
  if (!github?.available?.() || (!identity?.mode && !homes(store).length))
    fail("Making the GitHub issues needs GitHub; run gh auth login.", 409);
  const config = homeRepository(store, repository as string | null | undefined),
    held = store.get<Receipt>("receipts", receiptId("plan", plan.id));
  if (held?.number) {
    const home =
      store.get<Config>("github_repositories", held.repository) || config;
    return {
      home: "github",
      existing: true,
      repository: home.id,
      number: held.number,
    };
  }
  const epic = epicOfPlan(store.read(), plan.id);
  // The issue a plan came from becomes its spec issue when it lives in the
  // spec's home (R102.13). shortcut: only a plan with no epic reuses it;
  // under an epic a new issue is made, so the sub-issue link comes from the
  // create call. Lift this if an epic plan should reuse its input too.
  const input = plan.context?.newPlan?.source;
  if (!epic && reusableInput(input, config.id)) {
    const issue = await github.issue(config, input.number);
    if (issue && issue.state === "open") {
      remember(store, "plan", plan.id, config, issue, {
        planId: plan.id,
        epic: null,
        reused: true,
      });
      return {
        home: "github",
        existing: false,
        reused: true,
        repository: config.id,
        number: issue.number,
      };
    }
  }
  let epicIssue: {
    number: number;
    node_id?: string | null;
    owner?: string;
  } | null = null;
  if (epic) {
    const stored = store.get<Receipt>("receipts", receiptId("epic", epic.id));
    if (stored?.number)
      epicIssue = {
        number: stored.number,
        node_id: stored.nodeId,
        owner: stored.repository?.split("/")[0],
      };
    else {
      const made = await asJob("spec-issues", github).createIssue(config, {
        title: epic.title || epic.id,
        body: issueBody("epic", epic.id),
        ...(identity?.epicIssueType ? { type: identity.epicIssueType } : {}),
      });
      remember(store, "epic", epic.id, config, made);
      epicIssue = { ...made, owner: config.owner };
    }
  }
  // Made under its epic in the create call; GitHub links within one owner.
  const under =
    epicIssue?.node_id && lower(epicIssue.owner) === lower(config.owner)
      ? epicIssue.node_id
      : undefined;
  const body = issueBody("spec", String(plan.spec), {
    link: specLink(plan, config.id, branch),
    open: count?.open ?? 0,
  });
  const issue = await asJob("spec-issues", github).createIssue(config, {
    title: plan.title || plan.id,
    body,
    ...(under ? { parentIssueId: under } : {}),
    ...(assignees.length ? { assignees } : {}),
  });
  remember(store, "plan", plan.id, config, issue, {
    planId: plan.id,
    epic: epic?.id ?? null,
    body,
    ...(epic && !under
      ? {
          unlinked: {
            parent: `epic.${epic.id}`,
            reason: "GitHub links sub-issues only within one owner.",
          },
        }
      : {}),
  });
  return {
    home: "github",
    existing: false,
    repository: config.id,
    number: issue.number,
    ...(epicIssue ? { epicNumber: epicIssue.number } : {}),
  };
}

// Approvals the next tick publishes (workflow v1 rule 8.1), as plan ID ->
// approval commit: each approval this workspace adopts or makes. The tick
// also publishes each approved spec `unpublished` finds.
const PENDING = "publish.pending";
// Specs `unpublished` found that this runner does not publish (another
// login approved them, or their home has no GitHub name), as plan ID ->
// approval commit, so no later tick reads GitHub for them again.
const PASSED = "publish.passed";

export function queuePublish(
  store: Store,
  planId: string,
  commit: string | null | undefined,
) {
  if (!commit) return;
  const pending = store.getMeta<Record<string, string>>(PENDING) ?? {};
  if (pending[planId] === commit) return;
  store.setMeta(PENDING, { ...pending, [planId]: commit });
}

const loginsOf = (
  entries: (string | { login?: string } | null)[] | null | undefined,
) =>
  (entries ?? [])
    .map((entry) => (typeof entry === "string" ? entry : entry?.login))
    .filter((login): login is string => Boolean(login));

const configured = (store: Store, repository: string) =>
  homes(store).some((entry) => lower(entry.id) === lower(repository));

// Approved spec plans with a task not done and no spec issue receipt, as
// plan ID -> approval commit. A spec approved before its repository had a
// GitHub name, or read back by rebuild, is never queued at approval, and
// the assignee rule (8.3) holds it until its issue exists. A spec whose work
// is all done needs no issue, so none is made for it.
function unpublished(store: Store) {
  const counts = taskCounts(store),
    passed = store.getMeta<Record<string, string>>(PASSED) ?? {},
    found: Record<string, string> = {};
  for (const plan of store.list<Plan & { archivedAt?: string }>("plans")) {
    if (
      !plan.spec ||
      plan.deletedAt ||
      plan.archivedAt ||
      !counts.get(plan.id)?.open
    )
      continue;
    if (store.get<Receipt>("receipts", receiptId("plan", plan.id))?.number)
      continue;
    const commit = store.get<{ approval?: { commit?: string } }>(
      "approvals",
      plan.approvalId,
    )?.approval?.commit;
    if (commit && passed[plan.id] !== commit) found[plan.id] = commit;
  }
  return found;
}

// Publish each queued approval that has no spec issue (rule 8.1). Only the
// runner acting as the approver publishes, so runners do not race: the login
// that merged the approving pull request, signed the commit, or pushed it
// from Approve (the evidence cache), else the commit author's GitHub login.
// Before it creates an issue it reads the open issues for one with the
// spec's marker (rule 8.2). The new issue copies the approving pull
// request's assignees, and stays unassigned when it has none or there was
// no pull request.
//   evidence  the approval evidence cache (git-approvals evidenceCache)
//   homeOf    async plan -> the GitHub repository that holds its spec, or null
// Returns [{repository, error}]; a failed spec stays queued for the next tick.
export async function publishApproved(
  store: Store,
  {
    github,
    identity: given,
    evidence,
    homeOf,
    branch,
  }: {
    github: PublishGitHub & Parameters<typeof personOf>[0];
    identity: Identity | (() => Identity);
    evidence?: {
      get(commit: string):
        | {
            mergedBy?: string | null;
            signer?: string | null;
            pushedBy?: string | null;
            pull?: unknown;
          }
        | undefined;
    } | null;
    homeOf: (plan: Plan) => Promise<string | null>;
    // The specs branch of a repository (rule 8.5).
    branch?: (repository: string) => string;
  },
) {
  const pending = {
    ...unpublished(store),
    ...store.getMeta<Record<string, string>>(PENDING),
  };
  if (!Object.keys(pending).length) return [];
  // `identity` may be a function, read only when something is queued.
  const identity = typeof given === "function" ? given() : given;
  if (!github?.available?.()) {
    store.setMeta(PENDING, {});
    return [];
  }
  const left = { ...pending },
    passed = { ...store.getMeta<Record<string, string>>(PASSED) },
    errors: Errors = [],
    held = (planId: string) =>
      store.get<Receipt>("receipts", receiptId("plan", planId))?.number,
    counts = taskCounts(store);
  let login: string | null;
  try {
    login = await personOf(github);
    if (Object.keys(left).some((planId) => !held(planId)))
      errors.push(...(await readSpecIssues(store, github)).errors);
  } catch (error) {
    return [{ repository: "GitHub", error: (error as Error).message }];
  }
  for (const [planId, commit] of Object.entries(pending)) {
    const plan = store.get<Plan>("plans", planId);
    if (!plan || plan.deletedAt || held(planId) || !login) {
      delete left[planId];
      continue;
    }
    // An approval of a spec whose work is all done makes no issue (8.1).
    if (allDone(counts.get(planId))) {
      delete left[planId];
      passed[planId] = commit;
      continue;
    }
    let repository: string | null = null;
    try {
      repository = await homeOf(plan);
      if (!repository || !configured(store, repository)) {
        delete left[planId];
        passed[planId] = commit;
        continue;
      }
      const proof = evidence?.get(commit) ?? {},
        approval = store.get<{ id: string; approvedBy?: unknown }>(
          "approvals",
          plan.approvalId,
        );
      let actor =
        proof.mergedBy ??
        proof.signer ??
        proof.pushedBy ??
        noreplyLogin(approval?.approvedBy);
      if (!actor)
        actor =
          (await github.commit(repository, commit))?.author?.login ?? null;
      if (String(actor ?? "").toLowerCase() !== login.toLowerCase()) {
        delete left[planId];
        passed[planId] = commit;
        continue;
      }
      const assignees = proof.pull
        ? loginsOf(
            (await github.pullRequest(repository, proof.pull))?.assignees,
          )
        : [];
      await publishSpec(store, {
        github,
        identity,
        planId,
        repository,
        assignees,
        ...(branch ? { branch: branch(repository) } : {}),
      });
      delete left[planId];
    } catch (error) {
      errors.push({
        repository: repository ?? "GitHub",
        error: (error as Error).message,
      });
    }
  }
  store.setMeta(PENDING, left);
  store.setMeta(PASSED, passed);
  return errors;
}

// Keeps each published spec issue current (rules 8.5 and 8.7): its body
// links the spec and counts its open tasks, and once every task is done
// Avoozl closes it as completed unless a pull request's `Closes` already
// did. An input issue a spec reused keeps the body its author wrote. The
// receipt holds the body last written and when the spec was seen done, so
// an unchanged spec makes no GitHub call.
//   branch  the specs branch of a repository
// Returns [{repository, error}]; a failed spec is tried again next tick.
export async function refreshSpecIssues(
  store: Store,
  {
    github,
    branch,
  }: {
    github: PublishGitHub | null | undefined;
    branch: (repository: string) => string;
  },
) {
  const errors: Errors = [];
  if (!github?.available?.() || !github.updateIssue) return errors;
  const counts = taskCounts(store),
    client = asJob("spec-issues", github);
  for (const receipt of store.list<Receipt>("receipts")) {
    const repository = receipt.repository,
      number = receipt.number;
    if (receipt.level !== "plan" || !repository || !number) continue;
    if (receipt.closedAt) continue;
    const plan = store.get<Plan>("plans", receipt.planId);
    if (!plan?.spec || plan.deletedAt) continue;
    const count = counts.get(plan.id);
    if (!count?.total) continue;
    try {
      if (!count.open) {
        const issue = await client.issue(parseRepository(repository), number);
        if (issue?.state === "open")
          await client.updateIssue?.(repository, number, {
            state: "closed",
            state_reason: "completed",
          });
        store.put("receipts", {
          ...receipt,
          closedAt: new Date().toISOString(),
        });
        continue;
      }
      if (receipt.reused) continue;
      const body = issueBody("spec", plan.spec, {
        link: specLink(
          plan,
          repository,
          branch(repository),
          originOf(receipt.url),
        ),
        open: count.open,
      });
      if (receipt.body === body) continue;
      await client.updateIssue?.(repository, number, { body });
      store.put("receipts", { ...receipt, body });
    } catch (error) {
      errors.push({ repository, error: (error as Error).message });
    }
  }
  return errors;
}

// The lines a task pull request into `target` carries for its specs' issues
// (rule 8.6): `Closes #N` when the portion lands the spec's last open task,
// else `Part of #N`, since an earlier closing keyword would close the issue
// too soon. A spec with no issue, or whose issue lives in another
// repository, gets none: in plans-repo mode a code pull request never names
// the planning repository.
export function specIssueLines(
  store: Store | null | undefined,
  taskIds: string[],
  target: string,
) {
  if (!store) return [];
  const data = store.read(),
    landing = new Set(taskIds),
    lines: string[] = [];
  const plans = new Set(
    data.tasks
      .filter((task) => landing.has(task.id))
      .map((task) => task.planId),
  );
  for (const planId of plans) {
    if (!planId) continue;
    const receipt = store.get<Receipt>("receipts", receiptId("plan", planId));
    if (!receipt?.number || lower(receipt.repository) !== lower(target))
      continue;
    const left = data.tasks.some(
      (task) =>
        task.planId === planId &&
        !landing.has(task.id) &&
        !taskDone(task, (status) => statusComplete(data, status)),
    );
    lines.push(`${left ? "Part of" : "Closes"} #${receipt.number}`);
  }
  return lines;
}
