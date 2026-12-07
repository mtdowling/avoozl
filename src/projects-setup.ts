// PJ6, §D2, §D4: `avoozl projects setup` reports each board a tracker's
// policy names or an epic recorded, and offers, one terminal question
// each, the board, fields, options, views and visibility Projects sync
// needs. It never edits the policy. GitHub's API can't turn a workflow
// off, so setup prints the clicks and exits 1 while one is on. PJ11.7: it
// also reports stored task rows a board lost or archived, and drops the
// lost ones after a yes.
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
/** PJ3.3, PJ3.4, PJ10.2 to PJ10.5, PJ13.1: the text fields a pass writes. */
const TEXT = ["Progress", "Epic", "Task", "Group", "Waits on", "PR"];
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
  /** PJ11.7: the task rows the tracker's epics store. */
  rows: (p: Policy) => StoredRow[];
  /** PJ11.7: drops these stored rows, so the next pass adds them. */
  drop: (gone: StoredRow[]) => void;
};
/** PJ11.1: one task row a task stores. */
export type StoredRow = {
  epic: string;
  task: string;
  board: string;
  item: string;
};

// PJ6.1: the epics `repo` tracks, with each one's ledger.
function trackedLedgers(root: string, repo: string, hub: GitHub, p: Policy) {
  hub.labels = p.labels;
  hub.gateApp = p.gateApp;
  return mergedEpics(root, repo, p, hub).map(
    (name) => [name, new Ledger(hub, repo, name)] as const,
  );
}

/**
 * PJ6.1: the boards recorded in the state of each epic `repo` tracks. A
 * board the policy names for an epic replaces its recorded one, as in a
 * pass, so setup doesn't read a board no pass writes.
 */
export function recordedBoards(root: string, repo: string, hub: GitHub) {
  return (p: Policy) =>
    trackedLedgers(root, repo, hub, p).flatMap(([name, ledger]) =>
      p.projects?.epics[name] ? [] : (ledger.read().state.epicBoard ?? []),
    );
}

/**
 * PJ11.7: reads the task rows each tracked epic stores, and drops stored
 * rows from their tasks' state in one save per epic.
 */
export function storedRows(root: string, repo: string, hub: GitHub) {
  const ledgers = new Map<string, Ledger>();
  return {
    rows: (p: Policy): StoredRow[] =>
      trackedLedgers(root, repo, hub, p).flatMap(([epic, ledger]) => {
        ledgers.set(epic, ledger);
        return Object.entries(ledger.read().state.tasks).flatMap(([task, t]) =>
          Object.entries(t.rows ?? {}).map(([board, r]) => ({
            epic,
            task,
            board,
            item: r.item,
          })),
        );
      }),
    drop: (gone: StoredRow[]) => {
      for (const [epic, ledger] of ledgers) {
        const mine = gone.filter((g) => g.epic === epic);
        if (!mine.length) continue;
        // A fresh read, so a row a pass replaced since the report stays.
        const snap = ledger.read(),
          state = structuredClone(snap.state);
        let changed = false;
        for (const g of mine) {
          const rows = state.tasks[g.task]?.rows;
          if (rows?.[g.board]?.item !== g.item) continue;
          delete rows[g.board];
          if (!Object.keys(rows).length) delete state.tasks[g.task].rows;
          changed = true;
        }
        if (changed) ledger.save(snap, state);
      }
    },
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
  const stored = p.projects ? d.rows(p) : [],
    visibility = boardVisibility(hub, o.repo),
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
      rest = `${b.scope}/${b.owner}/projectsV2/${b.number}/views`;
    if (
      !views.includes("specs") &&
      (await confirm(`add the view Specs, a table of issues, to ${where}`))
    )
      hub.api(rest, "POST", {
        name: "Specs",
        layout: "table",
        filter: "is:issue",
      });
    // PJ13.2: the task row views, each filtered to `has:Task` (§D9).
    const group = named("Group"),
      taskViews = [
        {
          name: "Tasks",
          what: "a board of task rows with Status columns",
          needs: "a Status field",
          can: status?.dataType === "SINGLE_SELECT",
          view: () => ({
            layout: "board",
            vertical_group_by: [status!.databaseId],
          }),
        },
        {
          name: "Plan",
          what: "a table of task rows grouped by Group",
          needs: "a text Group field",
          can: group?.dataType === "TEXT",
          view: () => ({ layout: "table", group_by: [group!.databaseId] }),
        },
      ];
    for (const v of taskViews) {
      if (views.includes(v.name.toLowerCase())) continue;
      if (!v.can && d.terminal)
        log(`  The view ${v.name} needs ${v.needs}, so setup didn't add it.`);
      else if (await confirm(`add the view ${v.name}, ${v.what}, to ${where}`))
        hub.api(rest, "POST", {
          name: v.name,
          filter: "has:Task",
          ...v.view(),
        });
    }

    // PJ11.7: each stored task row the board no longer holds or archived.
    const mine = stored.filter((r) => r.board === url),
      found = new Map<string, { isArchived: boolean } | null>();
    for (let i = 0; i < mine.length; i += 100) {
      const ids = mine.slice(i, i + 100).map((r) => r.item);
      let nodes: ({ id?: string; isArchived: boolean } | null)[];
      try {
        nodes = gql(
          `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProjectV2Item { id isArchived } } }`,
          { ids },
        ).nodes;
      } catch (e) {
        // GitHub answers a deleted item with null and a NOT_FOUND error.
        const { data, errors } = e as {
          data?: { nodes?: typeof nodes };
          errors?: { type?: string }[];
        };
        if (!data?.nodes || !errors?.every((x) => x.type === "NOT_FOUND"))
          throw e;
        nodes = data.nodes;
      }
      ids.forEach((id, k) => found.set(id, nodes[k]?.id ? nodes[k] : null));
    }
    const label = (rs: StoredRow[]) =>
        rs.map((r) => `${r.task} (${r.epic})`).join(", "),
      deleted = mine.filter((r) => !found.get(r.item)),
      archived = mine.filter((r) => found.get(r.item)?.isArchived);
    if (mine.length)
      log(
        `  Task rows: ${mine.length} stored; deleted: ${label(deleted) || "none"}; archived: ${label(archived) || "none"}.`,
      );
    if (deleted.length) {
      if (
        await confirm(
          `drop the stored rows of the deleted task rows ${label(deleted)} on ${where}, so the next pass adds them`,
        )
      )
        d.drop(deleted);
      else unready = true;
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
