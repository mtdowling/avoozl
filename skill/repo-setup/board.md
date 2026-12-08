# Board

Part of the [repo-setup](SKILL.md) skill. Its names, such as `REPO`,
`DEFAULT` and `LABEL`, mean what the skill says.

## Plan the board

Read `BOARD` from the settings section. With `off` or no
key, plan nothing. With `new`, first look for a board titled with
`REPO`'s name that is already linked to `REPO`, which an earlier run
made before its setup PR merged:

```sh
gh api graphql -f query='{ repository(owner: "OWNER", name: "NAME") { projectsV2(first: 100) { nodes { number title } } } }'
```

When one exists, plan the `AGENTS.md` write that replaces
`BOARD: new` with its `OWNER/NUMBER`, and read it as below. Otherwise
plan a two-way write that creates the [board](#the-board), the same
`AGENTS.md` write with the new number, and one `web page:` line for
each [web step](#web-steps). With `OWNER/NUMBER`, read the board once:

```sh
gh api graphql -f query='{ organization(login: "OWNER") { projectV2(number: NUMBER) { repositories(first: 100) { nodes { nameWithOwner } } field(name: "Status") { ... on ProjectV2SingleSelectField { options { name } } } workflows(first: 20) { nodes { name enabled } } } } }'
```

For a board a user owns, write `user(login:` for
`organization(login:`. Plan a two-way write when `REPO` isn't linked
or a [lane](#the-board) is missing, and a `web page:` line for each
web step whose workflow is missing or off. The API reads no
workflow's target lane and no view's grouping, so a second run plans
those only for a new board.

## Apply the board

Make or fix the board, as [The board](#the-board) says,
before the setup PR, so the PR writes `BOARD: OWNER/NUMBER`.

## The board

The board is a GitHub project that shows each task issue and PR in a
Status lane, with one swimlane per spec's parent issue. GitHub's
built-in project workflows move most cards with no session running.
The work loop moves the rest, as its [Board](../work-loop/board.md)
section says.

| Lane | Moved by |
|---|---|
| Todo | the `Item added to project` and `Item reopened` workflows |
| In progress | the `Pull request linked to issue` workflow, when the claim's draft PR says `Closes #N`; the work loop for a claim with no `Closes` line |
| In review | the work loop, when it marks the PR ready |
| Done | the `Item closed` and `Pull request merged` workflows |

The board has no Ready lane: no GitHub event fires when an issue's last
blocker closes, so nothing could move a card into it.

Create it with `OWNER` the owner of `REPO` and `NAME` its name. Make it
public only when `REPO` is public:

```sh
gh project create --owner OWNER --title NAME --format json --jq .number
gh project edit NUMBER --owner OWNER --visibility PUBLIC
gh project link NUMBER --owner OWNER --repo REPO
gh project field-list NUMBER --owner OWNER --format json --jq '.fields[] | select(.name == "Status")'
```

A new board's Status field has the options `Todo`, `In Progress` and
`Done`. Set the four lanes, and keep the IDs of the three, since the
built-in workflows point at them:

```sh
gh api graphql -f query='mutation { updateProjectV2Field(input: { fieldId: "FIELD", singleSelectOptions: [
  { id: "TODO_ID", name: "Todo", color: GRAY, description: "" },
  { id: "PROGRESS_ID", name: "In progress", color: YELLOW, description: "" },
  { name: "In review", color: BLUE, description: "" },
  { id: "DONE_ID", name: "Done", color: GREEN, description: "" } ] }) { clientMutationId } }'
```

Add the open issues with `LABEL` and their open PRs once, one call a
second. The `Item added to project` workflow puts each in Todo, and the
`Pull request linked to issue` workflow moves an issue with an open PR
to In progress:

```sh
gh project item-add NUMBER --owner OWNER --url https://github.com/REPO/issues/N
```

Undo is `gh project delete NUMBER --owner OWNER`.

## Web steps

No API turns on a built-in workflow or sets a view's grouping. A person,
or a session driving a signed-in browser, makes these at
`https://github.com/orgs/OWNER/projects/NUMBER/workflows` and on the
board's views:

- `Auto-add to project`: `REPO`, filter `is:issue is:open label:LABEL`.
- A duplicate of it named `Auto-add pull requests`, filter
  `is:pr is:open`.
- `Pull request linked to issue`: set In progress.
- `Item reopened`: set Todo, and turn it on.
- `Auto-archive items`: filter
  `is:issue,pr is:closed,merged updated:<@today-1w`, and turn it on.
- `Auto-close issue`: turn it off, so a card dragged to Done never
  closes its issue.
- Keep GitHub's defaults for `Item added to project` (Todo),
  `Item closed` and `Pull request merged` (Done) and
  `Auto-add sub-issues to project`.
- A board view with Column by: Status and Swimlanes: Parent issue, and a
  table view with Group by: Parent issue. Keep each with
  `Save changes to new view` in the view tab's menu, then delete the
  first view: `Save view` dropped the Parent issue grouping on a view
  the API made.
