// PJ7.1: runs every GitHub Projects call that Projects sync and
// `projects setup` use against two throwaway private boards, and prints
// what GitHub answered beside what §D2 of the projects-sync spec says.
// It asks first, creates one board and a copy of it, adds an issue and a
// pull request to the scratch repository, and deletes nothing.
//
//   node scripts/projects-proof.ts --owner LOGIN --repo OWNER/SCRATCH \
//     [--other OWNER/REPO#N]
//
// `--other` names an issue from another owner for the board to accept.
// `--rows` runs the PJ14.1 draft row checks instead; see
// scripts/projects-rows-proof.ts.
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { GitHubApi } from "../src/github-api.ts";
import { repository } from "../src/policy.ts";
import {
  type RowsDeps,
  type RowsOptions,
  rowsProof,
} from "./projects-rows-proof.ts";

/** One GitHub API call through Avoozl's GitHub layer; tests pass a fake. */
export type Call = (endpoint: string, method?: string, body?: unknown) => any;
export type Deps = {
  call: Call;
  log: (line: string) => void;
  /** Whether a person can answer in this terminal. */
  terminal: boolean;
  /** Asks a question and returns the typed answer. */
  ask: (question: string) => Promise<string>;
  sleep: (ms: number) => Promise<unknown>;
  /** A suffix that makes this run's titles and branch unique. */
  stamp: string;
};
export type Options = { owner: string; repo: string; other?: string };

/** One PJ7.1 question, what GitHub answered and what §D2 says. */
export type Answer = {
  question: string;
  live: string;
  docs: string;
  ok: boolean;
};

const FIELDS = `fields(first: 50) { nodes {
  ... on ProjectV2FieldCommon { id databaseId name dataType }
  ... on ProjectV2SingleSelectField { options { id name color description } } } }`;
const NAMED = `nodes { ... on ProjectV2FieldCommon { name } }`;
const BOARD = `id number title url public
  items { totalCount }
  ${FIELDS}
  views(first: 20) { nodes { name layout
    groupByFields(first: 5) { ${NAMED} }
    verticalGroupByFields(first: 5) { ${NAMED} } } }
  workflows(first: 20) { nodes { name enabled } }`;

type Field = {
  id: string;
  databaseId: number;
  name: string;
  dataType: string;
  options?: { id: string; name: string; color: string; description: string }[];
};
type Board = {
  id: string;
  number: number;
  title: string;
  url: string;
  public: boolean;
  items: { totalCount: number };
  fields: { nodes: Field[] };
  views: {
    nodes: {
      name: string;
      layout: string;
      groupByFields: { nodes: { name?: string }[] };
      verticalGroupByFields: { nodes: { name?: string }[] };
    }[];
  };
  workflows: { nodes: { name: string; enabled: boolean }[] };
};

export function parseArgs(argv: string[]): Options | RowsOptions {
  const rows = argv.includes("--rows"),
    flags = new Map<string, string>();
  argv = argv.filter((a) => a !== "--rows");
  for (let i = 0; i < argv.length; i += 2) {
    if (
      !(rows ? /^--(owner|repo)$/ : /^--(owner|repo|other)$/).test(argv[i]) ||
      argv[i + 1] === undefined
    )
      throw Error(
        "Usage: node scripts/projects-proof.ts --owner LOGIN --repo OWNER/SCRATCH [--other OWNER/REPO#N]\n" +
          "       node scripts/projects-proof.ts --rows --owner LOGIN [--repo OWNER/SCRATCH]",
      );
    flags.set(argv[i].slice(2), argv[i + 1]);
  }
  const owner = flags.get("owner") ?? "",
    other = flags.get("other");
  if (!/^[A-Za-z0-9-]+$/.test(owner)) throw Error("Expected --owner LOGIN.");
  if (rows) {
    const repo = flags.get("repo");
    return repo === undefined
      ? { rows, owner }
      : { rows, owner, repo: repository(repo) };
  }
  if (other !== undefined && !/^[^/#]+\/[^/#]+#\d+$/.test(other))
    throw Error("Expected --other OWNER/REPO#N.");
  return { owner, repo: repository(flags.get("repo")), other };
}

const command = (o: Options) =>
  `node scripts/projects-proof.ts --owner ${o.owner} --repo ${o.repo}${o.other ? ` --other ${o.other}` : ""}`;

/** Runs the proof and returns its answers; [] when nothing ran. */
export async function projectsProof(o: Options, d: Deps): Promise<Answer[]> {
  const { call, log } = d,
    gql = (query: string, variables: Record<string, unknown> = {}) =>
      call("graphql", "POST", { query, variables }).data,
    attempt = <T>(body: () => T): T | Error => {
      try {
        return body();
      } catch (e) {
        return e as Error;
      }
    },
    said = (r: unknown) => (r instanceof Error ? `error: ${r.message}` : "ok");
  const [repoOwner, repoName] = o.repo.split("/");
  const start = gql(
    `query($owner: String!, $repoOwner: String!, $repoName: String!) {
      owner: repositoryOwner(login: $owner) { __typename id login }
      repo: repository(owner: $repoOwner, name: $repoName) {
        id isPrivate defaultBranchRef { name target { oid ... on Commit { tree { oid } } } } }
      mutations: __type(name: "Mutation") { fields { name } } }`,
    { owner: o.owner, repoOwner, repoName },
  );
  if (!start.owner) throw Error(`No GitHub user or organization ${o.owner}.`);
  if (!start.repo) throw Error(`No repository ${o.repo}.`);
  if (!start.repo.isPrivate)
    throw Error(`${o.repo} is public. Use a private scratch repository.`);
  const title = `avoozl-projects-proof-${d.stamp}`,
    plan = `Create two private boards owned by ${o.owner}, "${title}" and a copy, and an issue, a branch and a pull request in ${o.repo}. Nothing is deleted.`;
  if (!d.terminal) {
    log(
      `${plan}\nRun this in a terminal to answer the question:\n  ${command(o)}`,
    );
    return [];
  }
  if (!/^y(es)?$/i.test((await d.ask(`${plan} Go ahead? [y/N] `)).trim())) {
    log("Nothing created.");
    return [];
  }
  const ownerId: string = start.owner.id,
    org = start.owner.__typename === "Organization",
    answers: Answer[] = [],
    answer = (question: string, live: string, docs: string, ok: boolean) => {
      answers.push({ question, live, docs, ok });
      log(`${ok ? "matches" : "DIFFERS"} | ${question} | ${live} | ${docs}`);
    },
    board = (id: string): Board =>
      gql(
        `query($id: ID!) { node(id: $id) { ... on ProjectV2 { ${BOARD} } } }`,
        {
          id,
        },
      ).node,
    field = (b: Board, name: string) =>
      b.fields.nodes.find((f) => f.name?.toLowerCase() === name.toLowerCase()),
    status = (item: string): string =>
      gql(
        `query($id: ID!) { node(id: $id) { ... on ProjectV2Item {
          fieldValueByName(name: "Status") {
            ... on ProjectV2ItemFieldSingleSelectValue { name } } } } }`,
        { id: item },
      ).node.fieldValueByName?.name ?? "(none)",
    // PJ4.3: one request of aliased mutations.
    batch = (parts: string[]) =>
      gql(`mutation { ${parts.map((p, i) => `m${i}: ${p}`).join("\n")} }`),
    setValue = (project: string, item: string, f: Field, value: string) =>
      `updateProjectV2ItemFieldValue(input: { projectId: ${JSON.stringify(project)}, itemId: ${JSON.stringify(item)}, fieldId: ${JSON.stringify(f.id)}, value: ${
        f.dataType === "SINGLE_SELECT"
          ? `{ singleSelectOptionId: ${JSON.stringify(f.options?.find((x) => x.name.toLowerCase() === value.toLowerCase())?.id)} }`
          : `{ text: ${JSON.stringify(value)} }`
      } }) { clientMutationId }`,
    addItems = (project: string, content: string[]) =>
      Object.values(
        batch(
          content.map(
            (c) =>
              `addProjectV2ItemById(input: { projectId: ${JSON.stringify(project)}, contentId: ${JSON.stringify(c)} }) { item { id } }`,
          ),
        ) as Record<string, { item: { id: string } }>,
      ).map((r) => r.item.id),
    used = (): number => gql(`query { rateLimit { used } }`).rateLimit.used;

  // PJ2.5, PJ6.3: create, then set visibility. `public` is not an input.
  const created = gql(
    `mutation($owner: ID!, $title: String!) {
      createProjectV2(input: { ownerId: $owner, title: $title }) {
        projectV2 { id public url } } }`,
    { owner: ownerId, title },
  ).createProjectV2.projectV2;
  const madePublic: boolean = created.public;
  gql(
    `mutation($id: ID!) { updateProjectV2(input: { projectId: $id, public: false }) {
      projectV2 { public } } }`,
    { id: created.id },
  );
  log(`Board: ${created.url}`);

  // PJ6.4: the fields and views setup adds.
  for (const name of ["Progress", "Epic"])
    gql(
      `mutation($id: ID!, $name: String!) { createProjectV2Field(input: {
        projectId: $id, dataType: TEXT, name: $name }) { clientMutationId } }`,
      { id: created.id, name },
    );
  let a = board(created.id);
  const st = field(a, "Status") as Field,
    epic = field(a, "Epic") as Field,
    progress = field(a, "Progress") as Field;
  // §D2 names REST for views. GitHub's docs name the user's ID in the
  // path, but only the login answers.
  const views = `${org ? "orgs" : "users"}/${o.owner}/projectsV2/${a.number}/views`,
    specsView = attempt(() =>
      call(views, "POST", {
        name: "Specs",
        layout: "table",
        filter: "is:issue",
      }),
    ),
    prView = attempt(() =>
      call(views, "POST", {
        name: "Task PRs",
        layout: "board",
        filter: "is:pr",
        vertical_group_by: [st.databaseId],
        group_by: [epic.databaseId],
      }),
    );
  a = board(created.id);
  const grouped = a.views.nodes.find((v) => v.name === "Task PRs");
  answer(
    "View by API, grouped by a text field",
    `Specs: ${said(specsView)}; Task PRs: ${said(prView)}; columns ${
      grouped?.verticalGroupByFields.nodes.map((n) => n.name).join(",") ||
      "none"
    }, groups ${grouped?.groupByFields.nodes.map((n) => n.name).join(",") || "none"}`,
    "Yes, REST, with group_by and board columns",
    !(specsView instanceof Error) &&
      grouped?.groupByFields.nodes[0]?.name === "Epic" &&
      grouped?.verticalGroupByFields.nodes[0]?.name === "Status",
  );

  // §D4: workflows read; the person turns one off for the copy check.
  const defaults = a.workflows.nodes
    .filter((w) => w.enabled)
    .map((w) => w.name);
  answer(
    "Workflows on in a new board",
    defaults.join(", ") || "none",
    "Closed and merged items set Done",
    defaults.length === 2 &&
      defaults.includes("Item closed") &&
      defaults.includes("Pull request merged"),
  );
  const workflowMutations = start.mutations.fields
    .map((f: { name: string }) => f.name)
    .filter((n: string) => /Workflow/.test(n));
  answer(
    "Workflow mutations",
    workflowMutations.join(", ") || "none",
    "`enabled` reads; no mutation turns one off",
    workflowMutations.every((n: string) => /^delete/.test(n)),
  );

  // Content in the scratch repository: an issue and a pull request.
  const issue = call(`repos/${o.repo}/issues`, "POST", {
      title: `Projects proof ${d.stamp}`,
      body: "A throwaway issue for scripts/projects-proof.ts.",
    }),
    base = start.repo.defaultBranchRef,
    commit = call(`repos/${o.repo}/git/commits`, "POST", {
      message: `Projects proof ${d.stamp}`,
      tree: base.target.tree.oid,
      parents: [base.target.oid],
    }),
    branch = `projects-proof-${d.stamp}`;
  call(`repos/${o.repo}/git/refs`, "POST", {
    ref: `refs/heads/${branch}`,
    sha: commit.sha,
  });
  const pull = call(`repos/${o.repo}/pulls`, "POST", {
    title: `Projects proof ${d.stamp}`,
    head: branch,
    base: base.name,
    body: "A throwaway pull request for scripts/projects-proof.ts.",
  });
  log(`Issue: ${issue.html_url}\nPull request: ${pull.html_url}`);

  const sub = attempt(() =>
    gql(
      `mutation($issue: ID!, $sub: ID!) { addSubIssue(input: { issueId: $issue, subIssueId: $sub }) {
        clientMutationId } }`,
      { issue: issue.node_id, sub: pull.node_id },
    ),
  );
  answer(
    "PR as sub-issue",
    sub instanceof Error ? `refused (${sub.message})` : "accepted",
    "No: sub-issues take issues",
    sub instanceof Error,
  );

  // PJ2.1, PJ4.3: new items in one request, then values in one request.
  const [issueItem, pullItem] = addItems(a.id, [issue.node_id, pull.node_id]);
  batch([
    setValue(a.id, issueItem, st, "Todo"),
    setValue(a.id, issueItem, progress, "0/5"),
    setValue(a.id, issueItem, epic, "proof"),
    setValue(a.id, pullItem, st, "In progress"),
    setValue(a.id, pullItem, epic, "proof"),
  ]);
  const values = `issue ${status(issueItem)}, PR ${status(pullItem)}`;

  let foreign = "not checked: pass --other OWNER/REPO#N";
  if (o.other) {
    const [, otherOwner, otherName, n] = /^([^/]+)\/([^#]+)#(\d+)$/.exec(
        o.other,
      ) as string[],
      other = gql(
        `query($o: String!, $n: String!, $i: Int!) { repository(owner: $o, name: $n) {
          issue(number: $i) { id } } }`,
        { o: otherOwner, n: otherName, i: Number(n) },
      ).repository?.issue?.id,
      added = attempt(() => addItems(a.id, [other]));
    foreign =
      added instanceof Error
        ? `refused (${added.message})`
        : `accepted ${o.other}`;
  }
  answer(
    "Board accepts an issue from another owner",
    foreign,
    "Items from several repositories: yes",
    foreign.startsWith("accepted"),
  );

  // §D3: 20 aliased mutations per request; five such requests in about a
  // minute exceed 80 if GitHub counts each mutation as content.
  const before = used(),
    first = attempt(() =>
      batch(
        Array.from({ length: 20 }, (_, i) =>
          setValue(a.id, i % 2 ? pullItem : issueItem, epic, `proof-${i}`),
        ),
      ),
    ),
    // The rise covers the request and the second read.
    rise = used() - before;
  let sent = first instanceof Error ? 0 : 1,
    limit: Error | undefined = first instanceof Error ? first : undefined;
  for (; !limit && sent < 5; sent++) {
    await d.sleep(1000);
    const r = attempt(() =>
      batch(
        Array.from({ length: 20 }, (_, i) =>
          setValue(
            a.id,
            i % 2 ? pullItem : issueItem,
            epic,
            `proof-${sent}-${i}`,
          ),
        ),
      ),
    );
    if (r instanceof Error) limit = r;
  }
  answer(
    "20 aliased mutations in one request",
    `${first instanceof Error ? `failed (${first.message})` : "succeeded"}; rateLimit.used rose ${rise} across it and one read; ${sent} requests (${sent * 20} mutations) in a row: ${limit ? `stopped (${limit.message})` : "no limit hit"}`,
    "Requests of up to 20 mutations; 80 content-generating requests a minute, 5 secondary points a mutation request",
    !limit,
  );

  // PJ6.4: adding a Status option with each existing option's ID.
  const opts = st.options ?? [];
  const withIds = attempt(() =>
    gql(
      `mutation($f: ID!, $o: [ProjectV2SingleSelectFieldOptionInput!]) {
        updateProjectV2Field(input: { fieldId: $f, singleSelectOptions: $o }) { clientMutationId } }`,
      {
        f: st.id,
        o: [
          ...opts.map(({ id, name, color, description }) => ({
            id,
            name,
            color,
            description,
          })),
          { name: "Blocked", color: "RED", description: "" },
        ],
      },
    ),
  );
  const keptWithIds = status(issueItem);

  // An option list sent without IDs replaces every option. Items lose
  // their values, and the workflows that set Status turn off, which gives
  // the copy below a source with workflows off.
  const withoutIds = attempt(() =>
    gql(
      `mutation($f: ID!, $o: [ProjectV2SingleSelectFieldOptionInput!]) {
        updateProjectV2Field(input: { fieldId: $f, singleSelectOptions: $o }) { clientMutationId } }`,
      {
        f: st.id,
        o: [
          ...opts.map(({ name, color, description }) => ({
            name,
            color,
            description,
          })),
          { name: "Blocked", color: "RED", description: "" },
          { name: "Waiting", color: "GRAY", description: "" },
        ],
      },
    ),
  );
  const keptWithoutIds = status(issueItem);
  answer(
    "Adding a Status option keeps existing values",
    `with option IDs: ${said(withIds)}, issue still ${keptWithIds}; without IDs: ${said(withoutIds)}, issue then ${keptWithoutIds}`,
    "(not in §D2) setup adds options with each existing option's ID",
    keptWithIds === "Todo",
  );
  const offBefore = (x: Board) =>
    x.workflows.nodes.filter((w) => !w.enabled).length;
  for (let s = 0; s < 120 && !offBefore(a); s += 10) {
    await d.sleep(10000);
    a = board(a.id);
  }

  // PJ2.5: copy, then set visibility.
  const copied = gql(
    `mutation($p: ID!, $o: ID!, $t: String!) { copyProjectV2(input: {
      projectId: $p, ownerId: $o, title: $t, includeDraftIssues: false }) {
      projectV2 { id public url } } }`,
    { p: a.id, o: ownerId, t: `${title}-copy` },
  ).copyProjectV2.projectV2;
  const copyPublic: boolean = copied.public;
  gql(
    `mutation($id: ID!) { updateProjectV2(input: { projectId: $id, public: false }) {
      projectV2 { public } } }`,
    { id: copied.id },
  );
  log(`Copy: ${copied.url}`);
  a = board(a.id);
  const b = board(copied.id);
  answer(
    "Visibility after create and after copy",
    `create ${madePublic ? "public" : "private"}, copy ${copyPublic ? "public" : "private"}; after updateProjectV2 ${a.public || b.public ? "public" : "private"}`,
    "Not an input; updateProjectV2 sets public",
    !a.public && !b.public,
  );
  const shape = (x: Board) => ({
    fields: x.fields.nodes
      .map(
        (f) =>
          `${f.name}${f.options ? `[${f.options.map((p) => p.name).join("/")}]` : ""}`,
      )
      .sort()
      .join(", "),
    views: x.views.nodes
      .map(
        (v) =>
          `${v.name}:${v.layout}:${v.verticalGroupByFields.nodes.map((n) => n.name).join("+")}:${v.groupByFields.nodes.map((n) => n.name).join("+")}`,
      )
      .join(", "),
    off: x.workflows.nodes
      .filter((w) => !w.enabled)
      .map((w) => w.name)
      .sort()
      .join(", "),
  });
  const sa = shape(a),
    sb = shape(b);
  answer(
    "Copy keeps fields and options",
    sa.fields === sb.fields ? "same" : `source ${sa.fields}; copy ${sb.fields}`,
    "copyProjectV2 keeps views, fields and workflows",
    sa.fields === sb.fields,
  );
  answer(
    "Copy keeps views",
    sa.views === sb.views
      ? `same (${sb.views})`
      : `source ${sa.views}; copy ${sb.views}`,
    "copyProjectV2 keeps views, fields and workflows",
    sa.views === sb.views,
  );
  // The copy's workflows can change after copyProjectV2 returns, so read
  // them again until they match the source or two minutes pass.
  let later = sb,
    waited = 0;
  while (waited < 120 && later.off !== sa.off) {
    await d.sleep(10000);
    waited += 10;
    later = shape(board(copied.id));
  }
  answer(
    "Copy keeps workflows that are off",
    `source off: ${sa.off || "none"}; copy off at copy: ${sb.off || "none"}; after ${waited}s: ${later.off || "none"}`,
    "copyProjectV2 keeps views, fields and workflows",
    // Two empty lists match too, so the row needs a workflow off.
    sa.off !== "" && later.off === sa.off,
  );
  answer(
    "Copy holds no items",
    `${b.items.totalCount} items (source ${a.items.totalCount})`,
    "Copy keeps none of the items",
    b.items.totalCount === 0,
  );

  // PJ2.3: the same issue on the copy.
  const bst = field(b, "Status") as Field,
    [copyItem] = addItems(b.id, [issue.node_id]);
  batch([setValue(b.id, copyItem, bst, "Todo")]);
  log(`Copy item Status: ${status(copyItem)}.`);

  // PJ2.6: find a board by title.
  const found = gql(
    `query($l: String!, $t: String!) { repositoryOwner(login: $l) {
      ... on ProjectV2Owner { projectsV2(first: 5, query: $t) { nodes { title url } } } } }`,
    { l: o.owner, t: title },
  ).repositoryOwner.projectsV2.nodes.map((n: { title: string }) => n.title);
  answer(
    "Find a board by title",
    found.join(", ") || "none found",
    "(not in §D2) PJ2.6 looks up the epic's title",
    found.includes(title),
  );
  log(`Item values after the first write: ${values}.`);
  log(`Boards (private, not deleted):\n  ${a.url}\n  ${b.url}`);
  return answers;
}

const argv1 = process.argv[1];
if (
  argv1 &&
  realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
) {
  const hub = new GitHubApi(),
    rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const o = parseArgs(process.argv.slice(2)),
      d: RowsDeps = {
        call: (endpoint, method, body) => hub.api(endpoint, method, body),
        // shortcut: sends straight to GitHub and skips the limit
        // bookkeeping of `api`, which a one-off proof doesn't need.
        raw: (query, variables) => {
          const [r] = hub.exchange([
            { method: "POST", endpoint: "graphql", body: { query, variables } },
          ]);
          if (r instanceof Error) throw r;
          if (r.status !== 200)
            return {
              errors: [
                { message: `HTTP ${r.status}: ${r.text.slice(0, 300)}` },
              ],
            };
          return JSON.parse(r.text);
        },
        log: console.log,
        terminal: !!process.stdin.isTTY && !!process.stdout.isTTY,
        ask: (q) => rl.question(q),
        sleep: delay,
        stamp: new Date().toISOString().replace(/\D/g, "").slice(0, 14),
      };
    await ("rows" in o ? rowsProof(o, d) : projectsProof(o, d));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  } finally {
    rl.close();
  }
}
