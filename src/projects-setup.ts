// PJ6, §D2, §D4: `avoozl projects setup` reports each board a tracker's
// policy names or an epic recorded, and offers, one terminal question
// each, the board, fields, options, views and visibility Projects sync
// needs. It never edits the policy. GitHub's API can't turn a workflow
// off, so setup prints the clicks and exits 1 while one is on.
import type { GitHub } from "./github.ts";
import { parseBoard, type Policy } from "./policy.ts";
import { mergedEpics } from "./source.ts";
import { Ledger } from "./state.ts";
import { boardVisibility, trackerPolicy } from "./tracker.ts";

/** PJ3.1, PJ3.2: the Status options a pass writes, and a new option's color. */
const STATUS = [
  ["Todo", "GRAY"],
  ["In progress", "YELLOW"],
  ["In review", "BLUE"],
  ["Blocked", "RED"],
  ["Done", "PURPLE"],
] as const;
/** PJ3.3, PJ3.4: the text fields a pass writes. */
const TEXT = ["Progress", "Epic"];
/** §D4: the built-in workflows that set `Status` or close an issue. */
export const STATUS_WORKFLOWS = [
  "Item added to project",
  "Item reopened",
  "Item closed",
  "Pull request merged",
  "Pull request linked to issue",
  "Code changes requested",
  "Code review approved",
  "Auto-close issue",
];
/** PJ6.8: GitHub holds 50,000 items a board (§D2); setup warns before. */
const NEARLY_FULL = 45000;

type Option = { id: string; name: string; color: string; description: string };
type Field = {
  id: string;
  databaseId: number;
  name?: string;
  dataType: string;
  /** Set on `Status` while it syncs with issue statuses. */
  isIssueField?: boolean;
  options?: Option[];
};
type Project = {
  id: string;
  title: string;
  public: boolean;
  items: { totalCount: number };
  fields: { nodes: Field[] };
  views: { nodes: { name: string }[] };
  workflows: { nodes: { name: string; enabled: boolean }[] };
};
const FIELD = `... on ProjectV2FieldCommon { id databaseId name dataType }
  ... on ProjectV2SingleSelectField { isIssueField options { id name color description } }`;
const BOARD = `id title public items { totalCount }
  fields(first: 50) { nodes { ${FIELD} } }
  views(first: 50) { nodes { name } }
  workflows(first: 50) { nodes { name enabled } }`;

export type ProjectsOptions = {
  repo: string;
  /** PJ6.3: the user or organization to own a new shared board. */
  create?: string;
  yes?: boolean;
};
export type ProjectsDeps = {
  hub: GitHub;
  log: (line: string) => void;
  /** Whether a person can answer a question in this terminal. */
  terminal: boolean;
  ask: (question: string) => Promise<boolean>;
  /** PJ6.1: the board URLs recorded for the tracker's epics. */
  recorded: (p: Policy) => string[];
};

/**
 * PJ6.1: the boards recorded in the state of each epic `repo` tracks. A
 * board the policy names for an epic replaces its recorded one, as in a
 * pass, so setup doesn't read a board no pass writes.
 */
export function recordedBoards(root: string, repo: string, hub: GitHub) {
  return (p: Policy) => {
    hub.labels = p.labels;
    hub.gateApp = p.gateApp;
    return mergedEpics(root, repo, p, hub).flatMap((name) =>
      p.projects?.epics[name]
        ? []
        : (new Ledger(hub, repo, name).read().state.epicBoard ?? []),
    );
  };
}

/** Runs setup for the tracker `o.repo` and returns its exit code. */
export async function projectsSetup(
  o: ProjectsOptions,
  d: ProjectsDeps,
): Promise<number> {
  const { hub, log } = d;
  // PJ6.2: the scope comes first, so a token without it makes no other call.
  const scopes = hub.scopes();
  if (scopes && !scopes.includes("project")) {
    log(
      "Projects setup needs the project scope on your GitHub token. Run gh auth refresh -s project, then run setup again.",
    );
    return 1;
  }
  const p = trackerPolicy(hub, o.repo),
    boards = p.projects
      ? [p.projects.board, ...Object.values(p.projects.epics), ...d.recorded(p)]
      : [];
  // PJ1.2: a tracker without projects gets no Projects call.
  if (!boards.length && !o.create) {
    log(
      `${o.repo}'s policy has no projects, so setup reads no board. Name a board in its .github/avoozl-toolkit.json, or create one with --create OWNER.`,
    );
    return 0;
  }
  const visibility = boardVisibility(hub, o.repo),
    gql = (query: string, variables: Record<string, unknown>) =>
      hub.api<{ data: any }>("graphql", "POST", { query, variables }).data;
  // `held`: a change left for a terminal. `unready`: one a pass needs.
  let held = false,
    unready = false;
  /** PJ6.6: asks before one change; without a terminal makes none. */
  const confirm = async (what: string) => {
    if (!d.terminal) {
      log(`Would ${what}.`);
      held = true;
      return false;
    }
    if (
      o.yes ||
      (await d.ask(`${what[0].toUpperCase()}${what.slice(1)}? [y/N] `))
    )
      return true;
    log(`Left as it is: ${what}.`);
    return false;
  };
  const setPublic = (id: string) =>
    gql(
      `mutation($id: ID!, $public: Boolean!) { updateProjectV2(input: { projectId: $id, public: $public }) { projectV2 { public } } }`,
      { id, public: visibility === "public" },
    );

  if (o.create) {
    // PJ6.3: a shared board titled after the tracker, at the board visibility.
    const owner = gql(
        `query($login: String!) { repositoryOwner(login: $login) { id login } }`,
        { login: o.create },
      ).repositoryOwner,
      title = o.repo.split("/")[1];
    if (!owner) throw Error(`No GitHub user or organization ${o.create}.`);
    if (
      await confirm(
        `create a ${visibility} board "${title}" owned by ${owner.login}`,
      )
    ) {
      const made = gql(
        `mutation($owner: ID!, $title: String!) { createProjectV2(input: { ownerId: $owner, title: $title }) { projectV2 { id url } } }`,
        { owner: owner.id, title },
      ).createProjectV2.projectV2;
      setPublic(made.id);
      log(`Created ${made.url}, ${visibility}.`);
      log(
        `Add this to ${o.repo}'s .github/avoozl-toolkit.json: "projects": { "board": "${made.url}" }`,
      );
      boards.push(made.url);
    } else unready = true;
  }

  // PJ6.8: the repositories whose items a board holds, read once and only
  // for a public board.
  let secret: string[] | undefined;
  const privateRepos = () =>
    (secret ??= [
      ...new Set(
        Object.values(p.repositories)
          .map((r) => r.repository)
          .filter((r) => r.toLowerCase() !== o.repo.toLowerCase()),
      ),
    ]
      // A repository this login can't read counts as private.
      .filter(
        (r) =>
          hub.optional<{ private: boolean }>(`repos/${r}`)?.private ?? true,
      )
      .concat(visibility === "private" ? [o.repo] : []));

  let on = false;
  for (const url of new Set(boards)) {
    const b = parseBoard(url)!,
      owner = gql(
        `query($login: String!, $number: Int!) { repositoryOwner(login: $login) { login ... on ProjectV2Owner { projectV2(number: $number) { ${BOARD} } } } }`,
        { login: b.owner, number: b.number },
      ).repositoryOwner,
      project: Project | undefined = owner?.projectV2;
    if (!project) throw Error(`Could not read the board ${url}.`);
    const where = `${owner.login}'s board "${project.title}" (${url})`,
      fields = project.fields.nodes.filter((f) => f.name),
      named = (name: string) =>
        fields.find((f) => f.name!.toLowerCase() === name.toLowerCase());
    let status = named("Status");
    // PJ3.5: option names match ignoring case.
    const lacking = STATUS.filter(
        ([name]) =>
          !status?.options?.some(
            (x) => x.name.toLowerCase() === name.toLowerCase(),
          ),
      ),
      texts = TEXT.filter((name) => !named(name)),
      mistyped = [
        ...(status && status.dataType !== "SINGLE_SELECT" ? ["Status"] : []),
        ...TEXT.filter((n) => named(n) && named(n)!.dataType !== "TEXT"),
      ],
      enabled = project.workflows.nodes
        .filter((w) => w.enabled && STATUS_WORKFLOWS.includes(w.name))
        .map((w) => w.name);

    // PJ6.1: the report.
    log(
      `${url}: owner ${owner.login}, ${project.public ? "public" : "private"}, ${project.items.totalCount} items.`,
    );
    const missing = [
      ...(status ? [] : ["field Status"]),
      ...texts.map((n) => `field ${n}`),
      ...(status && !mistyped.includes("Status") && lacking.length
        ? [`Status options ${lacking.map(([n]) => n).join(", ")}`]
        : []),
    ];
    log(`  Missing: ${missing.join("; ") || "nothing"}.`);
    for (const n of mistyped) {
      log(
        `  ${n} is a ${named(n)!.dataType} field. A pass needs ${n === "Status" ? "a single select" : "a text"} field named ${n}; rename or delete this one.`,
      );
      unready = true;
    }
    log(
      `  Status ${status?.isIssueField ? "syncs" : "doesn't sync"} with issue statuses.`,
    );
    log(
      `  Workflows on that set Status or close an issue: ${enabled.join(", ") || "none"}.`,
    );
    // PJ6.8: a private board PJ6.5 would make public warns too.
    if ((project.public || visibility === "public") && privateRepos().length)
      log(
        `  Warning: this board ${project.public ? "is" : "would be made"} public and would hold items from the private ${privateRepos().join(", ")}.`,
      );
    if (project.items.totalCount > NEARLY_FULL)
      log(
        `  Warning: this board holds ${project.items.totalCount} items, near GitHub's limit of 50,000.`,
      );

    // PJ6.4: fields and options. An added option goes with each existing
    // option and its ID, so items keep their values (§D2).
    const add = (name: string, dataType: string, extra: object = {}) =>
      gql(
        `mutation($input: CreateProjectV2FieldInput!) { createProjectV2Field(input: $input) { projectV2Field { ${FIELD} } } }`,
        { input: { projectId: project.id, dataType, name, ...extra } },
      ).createProjectV2Field.projectV2Field as Field;
    const fresh = (list: readonly (readonly [string, string])[]) =>
      list.map(([name, color]) => ({ name, color, description: "" }));
    if (!status) {
      if (
        await confirm(
          `add the field Status with options ${STATUS.map(([n]) => n).join(", ")} to ${where}`,
        )
      )
        status = add("Status", "SINGLE_SELECT", {
          singleSelectOptions: fresh(STATUS),
        });
      else unready = true;
    } else if (!mistyped.includes("Status") && lacking.length) {
      if (
        await confirm(
          `add the Status options ${lacking.map(([n]) => n).join(", ")} to ${where}`,
        )
      )
        gql(
          `mutation($field: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]) { updateProjectV2Field(input: { fieldId: $field, singleSelectOptions: $options }) { clientMutationId } }`,
          {
            field: status.id,
            options: [
              ...(status.options ?? []).map(
                ({ id, name, color, description }) => ({
                  id,
                  name,
                  color,
                  description,
                }),
              ),
              ...fresh(lacking),
            ],
          },
        );
      else unready = true;
    }
    for (const name of texts)
      if (await confirm(`add the text field ${name} to ${where}`))
        fields.push(add(name, "TEXT"));
      else unready = true;

    // PJ6.4: the two views, through REST (§D2).
    const views = project.views.nodes.map((v) => v.name.toLowerCase()),
      rest = `${b.scope}/${b.owner}/projectsV2/${b.number}/views`,
      epic = named("Epic");
    if (
      !views.includes("specs") &&
      (await confirm(`add the view Specs, a table of issues, to ${where}`))
    )
      hub.api(rest, "POST", {
        name: "Specs",
        layout: "table",
        filter: "is:issue",
      });
    if (!views.includes("task prs")) {
      const groups =
        status?.dataType === "SINGLE_SELECT" && epic?.dataType === "TEXT";
      if (!groups && d.terminal)
        log(
          `  The view Task PRs needs a Status field and a text Epic field, so setup didn't add it.`,
        );
      else if (
        await confirm(
          `add the view Task PRs, a board of PRs with Status columns grouped by Epic, to ${where}`,
        )
      )
        hub.api(rest, "POST", {
          name: "Task PRs",
          layout: "board",
          filter: "is:pr",
          vertical_group_by: [status!.databaseId],
          group_by: [epic!.databaseId],
        });
    }

    // PJ6.5
    if (project.public !== (visibility === "public")) {
      if (await confirm(`make ${where} ${visibility}, as ${o.repo} is`))
        setPublic(project.id);
      else unready = true;
    }

    // PJ6.7, §D4: the clicks, since no API turns a workflow off.
    if (enabled.length) {
      on = true;
      log(
        `  Turn off these workflows: open ${url}, click the menu in the top right, click Workflows, then open each of ${enabled.join(", ")} and switch it off.`,
      );
    }
    if (status?.isIssueField) {
      on = true;
      log(
        `  Turn off issue status sync: open ${url}, click the menu in the top right, click Workflows, then under Statuses open Sync with issue status and switch it off.`,
      );
    }
  }
  if (held)
    log(
      `Without a terminal setup changes nothing. Run it in a terminal: avoozl projects setup --repo ${o.repo}${o.create ? ` --create ${o.create}` : ""}`,
    );
  return on || held || unready ? 1 : 0;
}
