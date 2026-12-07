// PJ14.1: runs, against a throwaway private board, every draft row call
// PJ9 to PJ13 use, and prints what GitHub answered beside what §D9 of the
// projects-sync spec says. It asks first. It deletes only what it made
// for the check: one draft item, the board's copy and the issue it
// converts a draft into.
//
//   node scripts/projects-proof.ts --rows --owner LOGIN [--repo OWNER/SCRATCH]
//
// `--repo` names a private repository for the converted draft and the
// timeline check; without it those two answers say they were skipped.
import type { Answer, Deps } from "./projects-proof.ts";

export type RowsOptions = { rows: true; owner: string; repo?: string };
/** A GraphQL request's whole answer: data and errors, both kept. */
export type RawAnswer = {
  data?: any;
  errors?: { message: string; type?: string; path?: (string | number)[] }[];
};
export type RowsDeps = Deps & {
  /** One GraphQL request whose errors don't drop its data (PJ11.9). */
  raw: (query: string, variables?: Record<string, unknown>) => RawAnswer;
};

type Field = {
  id: string;
  databaseId: number;
  name: string;
  options?: { id: string; name: string }[];
};
type Row = { item: string; draft: string };
type Item = {
  id: string;
  type: string;
  isArchived: boolean;
  content: {
    __typename: string;
    title?: string;
    body?: string;
    id?: string;
    url?: string;
  } | null;
  values: Record<string, string>;
};

const ITEM = `id type isArchived
  content { __typename ... on DraftIssue { id title body } ... on Issue { id url } }
  fieldValues(first: 20) { nodes {
    ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { name } } }
    ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } } } }`;
const TASK_FIELDS = ["Epic", "Task", "Group", "Waits on", "PR"];
const q = JSON.stringify;
const messages = (r: RawAnswer) =>
  (r.errors ?? []).map((e) => e.message).join("; ");

export const rowsCommand = (o: RowsOptions) =>
  `node scripts/projects-proof.ts --rows --owner ${o.owner}${o.repo ? ` --repo ${o.repo}` : ""}`;

/** Runs the PJ14.1 checks and returns their answers; [] when nothing ran. */
export async function rowsProof(
  o: RowsOptions,
  d: RowsDeps,
): Promise<Answer[]> {
  const { call, log } = d,
    gql = (query: string, variables: Record<string, unknown> = {}) =>
      call("graphql", "POST", { query, variables }).data;
  const owner = gql(
    `query($l: String!) { repositoryOwner(login: $l) { __typename id login } }`,
    {
      l: o.owner,
    },
  ).repositoryOwner;
  if (!owner) throw Error(`No GitHub user or organization ${o.owner}.`);
  let repo: { id: string; isPrivate: boolean } | undefined;
  if (o.repo) {
    const [ro, rn] = o.repo.split("/");
    repo = gql(
      `query($o: String!, $n: String!) { repository(owner: $o, name: $n) { id isPrivate } }`,
      {
        o: ro,
        n: rn,
      },
    ).repository;
    if (!repo) throw Error(`No repository ${o.repo}.`);
    if (!repo.isPrivate)
      throw Error(`${o.repo} is public. Use a private scratch repository.`);
  }
  const title = `avoozl-rows-proof-${d.stamp}`,
    plan = `Create a private board owned by ${o.owner}, "${title}", with about 100 draft rows, and a private copy of it that is deleted after one read. ${
      o.repo
        ? `Convert one draft to an issue in ${o.repo}, link a draft to that issue, then delete the issue.`
        : "Without --repo, the converted draft and timeline checks are skipped."
    } Nothing else is changed or deleted.`;
  if (!d.terminal) {
    log(
      `${plan}\nRun this in a terminal to answer the question:\n  ${rowsCommand(o)}`,
    );
    return [];
  }
  if (!/^y(es)?$/i.test((await d.ask(`${plan} Go ahead? [y/N] `)).trim())) {
    log("Nothing created.");
    return [];
  }

  const answers: Answer[] = [],
    answer = (question: string, live: string, docs: string, ok: boolean) => {
      answers.push({ question, live, docs, ok });
      log(`${ok ? "matches" : "DIFFERS"} | ${question} | ${live} | ${docs}`);
    };
  // PJ11.2: at least a second between two mutation requests.
  let wrote = false;
  const mutate = async (
      query: string,
      variables: Record<string, unknown> = {},
    ) => {
      if (wrote) await d.sleep(1000);
      wrote = true;
      return d.raw(query, variables);
    },
    sure = async (query: string, variables: Record<string, unknown> = {}) => {
      const r = await mutate(query, variables);
      if (r.errors?.length) throw Error(`GraphQL: ${messages(r)}`);
      return r.data;
    },
    // PJ4.3: one request of aliased mutations.
    batch = (parts: string[]) =>
      mutate(`mutation { ${parts.map((p, i) => `m${i}: ${p}`).join("\n")} }`),
    used = (): number => gql(`query { rateLimit { used } }`).rateLimit.used,
    read = (id: string): Item | null => {
      const n = gql(
        `query($id: ID!) { node(id: $id) { ... on ProjectV2Item { ${ITEM} } } }`,
        { id },
      ).node;
      if (!n?.id) return null;
      const values: Record<string, string> = {};
      for (const v of n.fieldValues.nodes)
        if (v?.field?.name) values[v.field.name] = v.text ?? v.name;
      return { ...n, values };
    },
    // Every item of a board page by page, with each one's Task value.
    page = (project: string, query?: string, archived = false) => {
      const found: { id: string; type: string; task?: string }[] = [];
      let after: string | null = null,
        pages = 0;
      do {
        const items: any = gql(
          `query($id: ID!, $after: String, $q: String, $s: [ProjectV2ItemArchivedState!]) { node(id: $id) { ... on ProjectV2 {
            items(first: 50, after: $after, query: $q, archivedStates: $s) {
              pageInfo { hasNextPage endCursor }
              nodes { id type fieldValueByName(name: "Task") { ... on ProjectV2ItemFieldTextValue { text } } } } } } }`,
          {
            id: project,
            after,
            q: query ?? null,
            s: archived ? ["ARCHIVED", "NOT_ARCHIVED"] : null,
          },
        ).node.items;
        pages++;
        for (const n of items.nodes)
          found.push({
            id: n.id,
            type: n.type,
            task: n.fieldValueByName?.text,
          });
        after = items.pageInfo.hasNextPage ? items.pageInfo.endCursor : null;
      } while (after);
      return { found, pages };
    };

  // PJ2.5: create, then set visibility.
  const board = (
    await sure(
      `mutation($o: ID!, $t: String!) { createProjectV2(input: { ownerId: $o, title: $t }) {
      projectV2 { id number url } } }`,
      { o: owner.id, t: title },
    )
  ).createProjectV2.projectV2;
  const p: string = board.id;
  let copy: string | undefined, issue: { id: string; url: string } | undefined;
  try {
    await sure(
      `mutation($id: ID!) { updateProjectV2(input: { projectId: $id, public: false }) { projectV2 { public } } }`,
      {
        id: p,
      },
    );
    log(`Board: ${board.url}`);
    // PJ13.1: the task row fields.
    await sure(
      `mutation { ${TASK_FIELDS.map(
        (name, i) =>
          `m${i}: createProjectV2Field(input: { projectId: ${q(p)}, dataType: TEXT, name: ${q(name)} }) { clientMutationId }`,
      ).join("\n")} }`,
    );
    const fields: Field[] = gql(
      `query($id: ID!) { node(id: $id) { ... on ProjectV2 { fields(first: 50) { nodes {
        ... on ProjectV2FieldCommon { id databaseId name }
        ... on ProjectV2SingleSelectField { options { id name } } } } } } }`,
      { id: p },
    ).node.fields.nodes;
    const f = (name: string) => fields.find((x) => x.name === name) as Field,
      text = (item: string, name: string, value: string) =>
        `updateProjectV2ItemFieldValue(input: { projectId: ${q(p)}, itemId: ${q(item)}, fieldId: ${q(f(name).id)}, value: { text: ${q(value)} } }) { projectV2Item { id } }`,
      status = (item: string, value: string) =>
        `updateProjectV2ItemFieldValue(input: { projectId: ${q(p)}, itemId: ${q(item)}, fieldId: ${q(f("Status").id)}, value: { singleSelectOptionId: ${q(f("Status").options?.find((x) => x.name === value)?.id)} } }) { projectV2Item { id } }`,
      add = (t: string, body: string) =>
        `addProjectV2DraftIssue(input: { projectId: ${q(p)}, title: ${q(t)}, body: ${q(body)} }) { projectItem { id content { ... on DraftIssue { id } } } }`,
      made = (r: RawAnswer): Row[] =>
        Object.values(r.data ?? {})
          .filter(Boolean)
          .map((x: any) => ({
            item: x.projectItem.id,
            draft: x.projectItem.content.id,
          }));

    // PJ11.9, §D10: five requests of 20 aliased adds, a second apart.
    const before = used(),
      rows: Row[] = [],
      sizes: number[] = [];
    let limited = "";
    for (let r = 0; r < 5 && !limited; r++) {
      const res = await batch(
        Array.from({ length: 20 }, (_, i) =>
          add(`Task row ${r * 20 + i}`, `Row ${r * 20 + i} of the PJ14 proof.`),
        ),
      );
      rows.push(...made(res));
      sizes.push(made(res).length);
      limited = messages(res);
    }
    const rise = used() - before;
    answer(
      "20 aliased draft adds in one request",
      `${sizes[0]} of 20 made${sizes[0] < 20 ? ` (${limited})` : ""}`,
      "PJ11.9 sends 20 adds in one request",
      sizes[0] === 20,
    );
    answer(
      "Content limit over five requests of 20 adds a second apart",
      `${rows.length} drafts in ${sizes.length} requests (${sizes.join(", ")}); ${limited ? `stopped: ${limited}` : "no limit hit"}; rateLimit.used rose ${rise}`,
      "80 content-generating requests a minute and 500 an hour; §D10 asks whether each add counts",
      !limited,
    );
    if (rows.length < 8)
      throw Error(`Only ${rows.length} drafts were made, too few to go on.`);

    // PJ10: Task on 20 rows in one request, then every field on the first.
    const [r0, r1, r2, r3, r4, r5] = rows,
      tasked = rows.slice(0, 20);
    await sure(
      `mutation { ${tasked.map((r, i) => `m${i}: ${text(r.item, "Task", `task-${i}`)}`).join("\n")} }`,
    );
    const want: Record<string, string> = {
      Status: "Todo",
      Task: "task-0",
      Epic: "proof",
      Group: "group-a",
      "Waits on": "task-1, task-2",
      PR: "https://example.com/pull/1",
    };
    await sure(
      `mutation { ${Object.entries(want)
        .filter(([k]) => k !== "Task")
        .map(
          ([k, v], i) =>
            `m${i}: ${k === "Status" ? status(r0.item, v) : text(r0.item, k, v)}`,
        )
        .join("\n")} }`,
    );
    const v0 = read(r0.item) as Item;
    answer(
      "A draft takes Status and text values",
      Object.keys(want)
        .map((k) => `${k} ${v0.values[k] ?? "(none)"}`)
        .join(", "),
      "A draft holds custom fields",
      Object.entries(want).every(([k, v]) => v0.values[k] === v),
    );

    // PJ10.6: an empty text value, then the clear mutation.
    const empty = await batch([text(r0.item, "Group", "")]),
      afterEmpty = (read(r0.item) as Item).values.Group;
    answer(
      'Text value ""',
      empty.errors?.length
        ? `refused (${messages(empty)})`
        : `accepted; Group then ${afterEmpty ?? "(none)"}`,
      "PJ10.6 clears with clearProjectV2ItemFieldValue, never a value",
      true,
    );
    const cleared = await batch([
      `clearProjectV2ItemFieldValue(input: { projectId: ${q(p)}, itemId: ${q(r0.item)}, fieldId: ${q(f("PR").id)} }) { projectV2Item { id } }`,
    ]);
    const afterClear = (read(r0.item) as Item).values.PR;
    answer(
      "clearProjectV2ItemFieldValue clears a text value",
      cleared.errors?.length
        ? `refused (${messages(cleared)})`
        : `PR then ${afterClear ?? "(none)"}`,
      "Clear a value: clearProjectV2ItemFieldValue takes text fields",
      !cleared.errors?.length && afterClear === undefined,
    );

    // PJ11.3: a new title and body.
    await sure(
      `mutation($d: ID!) { updateProjectV2DraftIssue(input: { draftIssueId: $d, title: "Task row 0 renamed", body: "New body." }) { draftIssue { id } } }`,
      { d: r0.draft },
    );
    const renamed = (read(r0.item) as Item).content;
    answer(
      "updateProjectV2DraftIssue changes a title and a body",
      `title "${renamed?.title}", body "${renamed?.body}"`,
      "updateProjectV2DraftIssue with the draft's ID",
      renamed?.title === "Task row 0 renamed" && renamed?.body === "New body.",
    );

    // PJ11.6: a write to an archived row.
    await sure(
      `mutation($p: ID!, $i: ID!) { archiveProjectV2Item(input: { projectId: $p, itemId: $i }) { item { id } } }`,
      { p, i: r1.item },
    );
    const toArchived = await batch([text(r1.item, "Task", "archived-write")]),
      archived = read(r1.item) as Item;
    answer(
      "A field write to an archived item",
      `${toArchived.errors?.length ? `refused (${messages(toArchived)})` : "succeeded"}; Task ${archived.values.Task}, ${archived.isArchived ? "still archived" : "no longer archived"}`,
      'PJ11.6: refused with "The item is archived and cannot be updated"; the pass skips it and never restores it',
      /archived and cannot be updated/.test(messages(toArchived)) &&
        archived.values.Task === "task-1" &&
        archived.isArchived,
    );

    // PJ11.5, PJ11.9: a request that writes a deleted row and two others.
    await sure(
      `mutation($p: ID!, $i: ID!) { deleteProjectV2Item(input: { projectId: $p, itemId: $i }) { deletedItemId } }`,
      { p, i: r2.item },
    );
    const mixed = await batch([
        text(r2.item, "Task", "deleted-write"),
        text(r3.item, "Task", "after-delete-3"),
        text(r4.item, "Task", "after-delete-4"),
      ]),
      others = [read(r3.item)?.values.Task, read(r4.item)?.values.Task];
    answer(
      "A write to a deleted item, with two others in the request",
      `errors: ${
        (mixed.errors ?? [])
          .map(
            (e) =>
              `${e.type ?? "(no type)"} at ${(e.path ?? []).join(".")}: ${e.message}`,
          )
          .join("; ") || "none"
      }; data ${q(mixed.data ?? null)}; the others read ${others.join(", ")}`,
      "PJ11.5: an error naming the item missing; PJ11.9: data holds the answers that succeeded",
      !!mixed.errors?.length &&
        !!mixed.data?.m1 &&
        !!mixed.data?.m2 &&
        others[0] === "after-delete-3" &&
        others[1] === "after-delete-4",
    );

    // PJ11.4: Task values in a paged read, and the has:Task filter.
    const live = new Set(
        tasked.filter((r) => r !== r1 && r !== r2).map((r) => r.item),
      ),
      all = page(p),
      withTask = all.found.filter((x) => x.task !== undefined),
      same = (ids: string[], expect: Set<string>) =>
        ids.length === expect.size && ids.every((id) => expect.has(id));
    answer(
      "A draft's Task value in a paged item list",
      `${all.found.length} items in ${all.pages} pages of 50; ${withTask.length} carry Task`,
      "PJ11.4 reads Task values while it pages the board",
      same(
        withTask.map((x) => x.id),
        live,
      ),
    );
    const filtered = page(p, "has:Task"),
      filteredAll = page(p, "has:Task", true);
    answer(
      "has:Task in items(query:)",
      `${filtered.found.length} items; ${filteredAll.found.length} with archived ones`,
      "Filter task rows with has:Task; PJ11.4 includes archived ones",
      same(
        filtered.found.map((x) => x.id),
        live,
      ) &&
        same(
          filteredAll.found.map((x) => x.id),
          new Set([...live, r1.item]),
        ),
    );
    // PJ13.2: the Tasks and Plan views, read back through their items.
    const views = `${owner.__typename === "Organization" ? "orgs" : "users"}/${o.owner}/projectsV2/${board.number}/views`,
      viewed = [
        {
          name: "Tasks",
          layout: "board",
          filter: "has:Task",
          vertical_group_by: [f("Status").databaseId],
        },
        {
          name: "Plan",
          layout: "table",
          filter: "has:Task",
          group_by: [f("Group").databaseId],
        },
      ].map((v) => {
        try {
          const made = call(views, "POST", v),
            items: unknown[] = call(
              `${views}/${made.number}/items?per_page=100`,
            );
          return {
            name: v.name,
            said: `${items.length} items`,
            ok: items.length === live.size,
          };
        } catch (e) {
          return {
            name: v.name,
            said: `error: ${(e as Error).message}`,
            ok: false,
          };
        }
      });
    answer(
      "has:Task in a view",
      viewed.map((v) => `${v.name}: ${v.said}`).join("; "),
      `REST views take filter, group_by and vertical_group_by; ${live.size} rows expected`,
      viewed.every((v) => v.ok),
    );

    // PJ11.10, and a link in a body, need an issue in --repo.
    if (repo) {
      const conv = await sure(
          `mutation($i: ID!, $r: ID!) { convertProjectV2DraftIssueItemToIssue(input: { itemId: $i, repositoryId: $r }) {
            item { id content { ... on Issue { id url } } } } }`,
          { i: r5.item, r: repo.id },
        ).then((x) => x.convertProjectV2DraftIssueItemToIssue.item),
        converted = read(conv.id) as Item;
      issue = conv.content;
      log(`Converted issue: ${issue?.url}`);
      const draftEdit = await mutate(
          `mutation($d: ID!) { updateProjectV2DraftIssue(input: { draftIssueId: $d, title: "Renamed after convert" }) { draftIssue { id } } }`,
          { d: r5.draft },
        ),
        fieldWrite = await batch([text(conv.id, "Task", "converted-write")]),
        after = read(conv.id) as Item;
      answer(
        "A converted draft's item",
        `item ID ${conv.id === r5.item ? "kept" : "changed"}, type ${converted.type}, content ${converted.content?.__typename}, Task ${converted.values.Task}; draft update then ${draftEdit.errors?.length ? `refused (${messages(draftEdit)})` : "accepted"}; field write ${fieldWrite.errors?.length ? `refused (${messages(fieldWrite)})` : `succeeded, Task ${after.values.Task}`}`,
        "PJ11.10: no longer a draft, its fields still written",
        converted.type === "ISSUE" &&
          !fieldWrite.errors?.length &&
          after.values.Task === "converted-write",
      );
      const timeline = () =>
          gql(
            `query($id: ID!) { node(id: $id) { ... on Issue { timelineItems(first: 50) { nodes { __typename } } } } }`,
            {
              id: issue?.id,
            },
          ).node.timelineItems.nodes.map(
            (n: { __typename: string }) => n.__typename,
          ) as string[],
        earlier = timeline();
      await batch([
        add(
          "Timeline proof",
          `Links ${issue?.url} and #${issue?.url?.split("/").pop()}.`,
        ),
      ]);
      // GitHub writes cross-references a moment after the write.
      await d.sleep(10000);
      const later = timeline();
      answer(
        "A link in a draft's body adds a timeline event",
        `before: ${earlier.join(", ") || "none"}; after: ${later.join(", ") || "none"}`,
        "(not in §D9) a row's body links its spec issue and PR",
        true,
      );
    } else {
      for (const question of [
        "A converted draft's item",
        "A link in a draft's body adds a timeline event",
      ])
        answer(
          question,
          "skipped: pass --repo OWNER/SCRATCH",
          "(needs an issue)",
          false,
        );
    }

    // PJ2.5: a copy without drafts, read once, then deleted.
    const copied = (
      await sure(
        `mutation($p: ID!, $o: ID!, $t: String!) { copyProjectV2(input: {
          projectId: $p, ownerId: $o, title: $t, includeDraftIssues: false }) { projectV2 { id url } } }`,
        { p, o: owner.id, t: `${title}-copy` },
      )
    ).copyProjectV2.projectV2;
    copy = copied.id;
    await sure(
      `mutation($id: ID!) { updateProjectV2(input: { projectId: $id, public: false }) { projectV2 { public } } }`,
      {
        id: copy,
      },
    );
    const held = page(copied.id, undefined, true).found;
    answer(
      "A copy made with includeDraftIssues: false",
      `${held.length} items, ${held.filter((x) => x.type === "DRAFT_ISSUE").length} drafts`,
      "copyProjectV2 takes includeDraftIssues",
      !held.some((x) => x.type === "DRAFT_ISSUE"),
    );
  } finally {
    // Only what this run made for the check.
    if (copy) {
      await mutate(
        `mutation($id: ID!) { deleteProjectV2(input: { projectId: $id }) { clientMutationId } }`,
        {
          id: copy,
        },
      );
      log("Copy deleted.");
    }
    if (issue) {
      const gone = await mutate(
        `mutation($id: ID!) { deleteIssue(input: { issueId: $id }) { clientMutationId } }`,
        {
          id: issue.id,
        },
      );
      if (!gone.errors?.length) log(`Converted issue deleted: ${issue.url}`);
      else {
        // Deleting needs admin; closing is the next best thing.
        await mutate(
          `mutation($id: ID!) { closeIssue(input: { issueId: $id }) { clientMutationId } }`,
          { id: issue.id },
        );
        log(
          `Converted issue closed, since deleting was refused (${messages(gone)}): ${issue.url}`,
        );
      }
    }
  }
  log(`Board (private, kept): ${board.url}`);
  return answers;
}
