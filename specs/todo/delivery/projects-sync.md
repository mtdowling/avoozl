---
repo: self
category: Delivery
coverage: required
---

# Show spec issues and tasks on GitHub Projects

A tracker can name a shared GitHub Projects board, and each epic gets a
board of its own. Each writing pass keeps the spec issues on those boards
current, and gives each task one draft row on its epic's board. A board
shows each spec's status and progress, and each task's status, group,
prerequisites and PR.

```json
{
  "projects": {
    "board": "https://github.com/users/alice/projects/4"
  }
}
```

Alice's tracker repository is public, so her shared board for every spec
is public too. When a pass
first drives the `union-mapping` epic, it copies the shared board into a
public `union-mapping` board and records its URL in the epic's spec
issue. The same pass adds a draft row for each of the epic's 5 tasks to
the `union-mapping` board, each `Todo`, with its task ID, group and the
tasks it waits on. When the pass claims `union-fixtures`, its row and the
`union-mapping` spec issue move to `In progress`. When the worker opens PR
#34, the next pass links it in the `union-fixtures` row, which shows
`In review` while its checks run. PR #34 gets no row of its own. Once the
pass verifies its landing, the row shows `Done` and the spec issue's
`Progress` reads `2/5`.

## Requirements

Avoozl keeps a spec's state in its spec issue and state comments, and a
task's work in its task PR. Neither shows on a board, so a team that plans
in GitHub Projects tracks Avoozl's work by hand.

### Requirement PJ1: Turn sync on per tracker

1. The tracker policy MUST accept `projects`, an object with `board`, the
   URL of one user or organization project; optional `epics`, which maps
   a root epic's name to another project URL; and optional `epicBoards`,
   a boolean that defaults to `true`. A policy MUST refuse any other key,
   a URL that doesn't name a project, and an `epics` key that isn't a
   root epic name.
2. A policy without `projects` MUST make no Projects call, in a pass, in
   `status` or in `setup`.
3. Two trackers MUST be able to name the same `board`.
4. A tracker's board visibility MUST be the visibility of the tracker
   repository, the one that holds the specs and spec issues, whatever
   else the policy holds.
5. When a board in the policy or recorded for an epic is public and the
   tracker repository is private, a pass MUST make no write to that board
   and raise one Needs you row naming the board.

### Requirement PJ2: Choose what each board holds

1. The `board` MUST hold the spec issue of each spec a writing pass
   drives. A spec that no pass drives after sync is turned on MUST NOT be
   added.
2. An epic's board MUST hold the epic's spec issues, its included child
   specs' issues among them, and one task row under PJ9 for each task of
   those specs.
3. An item on several boards MUST get the same field values on each.
4. Avoozl MUST NOT add any other issue, PR or draft, or delete an item. It
   MUST archive an item only under PJ11 and PJ12.
5. Unless `epicBoards` is `false`, a writing pass that drives a root epic
   with no board in `epics` and none recorded MUST create the epic's
   board by copying the shared board, owned by the shared board's owner
   and titled after the epic. It MUST set the copy to the board
   visibility, and record the copy's URL in the state comment of the
   epic's spec issue in the same pass.
6. Before it creates an epic's board, the pass MUST look for a board with
   exactly that title owned by that owner and, when it finds one, record
   and use it instead. An epic MUST get at most one created board.

### Requirement PJ3: Set the fields

1. Each item MUST carry GitHub's built-in `Status` field. A task row's
   `Status` MUST be `Todo` while its task's row is `ready`,
   `prerequisites`, `approval` or `manual`; `In progress` while its row
   is `claim`, `running`, `dispatch`, `dispatch-unknown`, `repair` or
   `stacked`, or its PR is a draft; `In review` while its row is `checks`,
   `base-update`, `queued`, `merge-queue`, `landing`, `review`,
   `human-review` or `human-merge`; `Blocked` while its row is
   `conflict`, `configuration`, `held`, `human-host`, `repair-failed`,
   `review-cap`, `policy` or `paused` or its task is stopped; and `Done`
   once the pass verifies its landing. A row kind this clause doesn't name
   MUST get no `Status` write. When more than one value applies, `Done`
   MUST win, then `Blocked`, then `In progress` for a draft PR.
2. A spec issue's `Status` MUST be `Todo` before any of its tasks is
   claimed or landed, `In progress` from then on, and `Done` once the pass
   closes the issue as completed.
3. A spec issue MUST carry `Progress`, a text field holding its verified
   landed tasks out of all its tasks, such as `2/5`.
4. Each item MUST carry `Epic`, a text field holding its root epic's name.
5. Option names MUST match a board's existing options ignoring case.
6. Once a PR stops being its task's PR, the pass MUST make no further
   write for its item.

### Requirement PJ4: Write on a change only

1. Every Projects read and write MUST go through Avoozl's GitHub layer.
2. A pass MUST store, in the state comment that already holds the item's
   task or spec, each board's item ID and the values it last wrote. It
   MUST write only values that differ, and store them in that comment's
   next edit.
3. A pass MUST send a board's new items in one request, then its field
   values in one request, each of at most 20 mutations, and MUST read the
   board's field and option IDs at most once.
4. A pass with nothing to change MUST make no Projects call.
5. A read-only pass and a paused pass MUST make no Projects write and
   create no board.
6. A Projects error MUST NOT stop a claim, dispatch or landing. The pass
   MUST report a `projects` warning in `status`, keep the stored values,
   and retry that board no sooner than an hour later.

### Requirement PJ5: Leave a board's settings alone

1. Apart from creating an epic's board under PJ2.5, a pass MUST NOT
   create or change a project, field, option, view, workflow or
   visibility.
2. When a board lacks `Status`, `Progress`, `Epic` or a `Status` option
   from PJ3, the pass MUST skip the missing value and report a `projects`
   warning naming it.

### Requirement PJ6: Set up a board

1. `avoozl projects setup --repo OWNER/TRACKER` MUST report, for each
   board in the policy and each recorded epic board, its owner,
   visibility, item count, missing fields and options, whether `Status`
   syncs with issue statuses, and each built-in workflow that is on and
   sets `Status` or closes an issue.
2. When the token lacks the `project` scope, setup MUST name the scope
   and `gh auth refresh -s project`, and make no other call.
3. `--create OWNER` MUST offer to create a shared board titled after the
   tracker, set it to the board visibility, and then print the policy
   line that names it. Setup MUST NOT edit the policy.
4. Setup MUST offer to add each missing field and option, and the views
   `Specs`, a table of issues, `Tasks` and `Plan` under PJ13. Adding an
   option MUST send each existing option with its ID, so items keep their
   values.
5. Setup MUST offer to set a board to the board visibility when the two
   differ.
6. Each create, add or visibility change in PJ6.3 to PJ6.5 MUST name the
   owner, board and change and ask in the terminal. `--yes` MUST skip
   only that question. Without a terminal, setup MUST change nothing and
   print the command to run.
7. For each workflow PJ6.1 reports and for issue status sync, setup MUST
   print the clicks that turn it off and exit 1 until none is on.
8. Setup MUST warn when a public board would hold items from a private
   repository, and when a board holds more than 45,000 items.

### Requirement PJ7: Check the calls live

1. A script MUST run, against a throwaway private board and a scratch
   repository, every call PJ2 to PJ6 use, and record: the board's
   visibility after create and after copy; whether a copy keeps the
   source's fields, options, views and workflows that are off; whether a
   PR can be a sub-issue; whether a view can group by a text field;
   whether 20 aliased mutations in one request succeed and how GitHub
   counts them against its content limit; whether adding a `Status`
   option keeps existing values; and whether the board accepts an issue
   from another owner.
2. When an answer differs from §D2, the task MUST change the design and
   the requirement it affects in the same PR.

### Requirement PJ8: Sync this repository and Nupp

1. The `mtdowling/avoozl` tracker policy MUST turn sync on with a public
   shared board owned by the user `mtdowling`.
2. The `nupp-lang/nupp` tracker policy on `core-dev` MUST turn sync on
   with a new public shared board owned by the organization `nupp-lang`.
   That board MUST NOT be one the Nupp team already uses.
3. On each shared board, no built-in workflow that sets `Status` or
   closes an issue MUST be on, and `Status` MUST NOT sync with issue
   statuses.
4. A writing pass in each tracker MUST set `Status` on a real spec issue,
   and a check MUST show it.

### Requirement PJ9: Give each task one draft row

1. A writing pass MUST give each task of each spec on an epic's board
   one draft item on that board, a task row, made with
   `addProjectV2DraftIssue`. Its title MUST be the task's title without
   its refs and tags.
2. A task row's body MUST link the task's spec issue and, once the task
   has a PR, that PR. A pass MUST NOT assign anyone to a task row, write
   an `@` mention in it, or convert it to an issue.
3. A pass MUST NOT add a task row to the shared `board`. An epic with no
   board of its own, because `epicBoards` is `false` and `epics` names
   none, MUST get no task rows.
4. A pass MUST write task rows only to a board it may write under PJ1.5,
   so a task row has the board visibility of PJ1.4.
5. Each task MUST have at most one task row on a board that a pass
   stores.

### Requirement PJ10: Set a task row's fields

1. A task row MUST carry `Status` under PJ3.1 and `Epic` under PJ3.4.
2. A task row MUST carry `Task`, a text field holding the task's ID.
3. A task row MUST carry `Group`, a text field holding the ID of the
   innermost group that lists the task, and no value for a task that no
   group lists.
4. A task row MUST carry `Waits on`, a text field holding the IDs of the
   task's prerequisites that lack a verified landing, in plan order and
   joined by `, `, and no value once none is left.
5. A task row MUST carry `PR`, a text field holding the URL of the task's
   current PR, and no value while it has none. A member of a set under
   MT3 of the multi-task-pr spec MUST show its set's PR, and a stacked
   task under SK3 of the stacks spec its own PR.
6. Clearing a value MUST use `clearProjectV2ItemFieldValue`.
7. When a board lacks `Task`, the pass MUST add no task row to it and
   report a `projects` warning naming the field. When it lacks `Group`,
   `Waits on` or `PR`, the pass MUST still add the task row, skip that
   value and report a `projects` warning naming the field, as PJ5.2
   does.

### Requirement PJ11: Keep the rows in step with the plan

1. A pass MUST store each task row's board, item ID, draft ID and the
   title and values it last wrote in the task's own stored state, under
   PJ4.2. It MUST find a task's row by that stored item ID, and never by
   a draft's title or body.
2. A pass MUST write task rows only on a change, in the requests PJ4.3
   names, through the GitHub layer of PJ4.1, and under PJ4.4 to PJ4.6. A
   pass MUST wait at least one second between two mutation requests.
3. After an approved revision, a pass MUST add a task row for each new
   task, update the title of a row whose task's title changed with
   `updateProjectV2DraftIssue`, and archive the row of each task the
   approved plan no longer has, then drop its stored row.
4. When a pass is about to add task rows to a board, its read of that
   board MUST also list the board's items with the filter `has:Task`,
   archived ones included, with their `Task` and `Epic` values. For a
   task with no stored row, the pass MUST adopt an item whose `Task`
   holds the task's ID, whose `Epic` is the epic's name and that no
   stored row names, instead of adding a new one.
5. When GitHub answers a write to a stored row with an error naming the
   item as missing, the pass MUST drop that stored row and add or adopt a
   row for the task in the first writing pass after the board's rest
   under PJ4.6.
6. A pass MUST skip field writes to a row that a person archived, keep
   its stored row, add no new row for its task and MUST NOT restore it.
   GitHub refuses such a write with `The item is archived and cannot be
   updated`, and that refusal MUST NOT count as a failed board under
   PJ4.6.
7. `avoozl projects setup` MUST report each stored task row that no
   longer exists on its board or is archived. For the ones that no longer
   exist, it MUST ask under PJ6.6 and then drop their stored rows, so the
   next writing pass adds them.
8. A pass MUST archive a removed task's row before it drops the task's
   stored state, including when `settleRemoved` releases it.
9. When GitHub answers a request of task row mutations with errors, the
   pass MUST store each answer the request's `data` holds before it
   handles the error, so a draft GitHub made is stored even when another
   mutation in the same request failed.
10. A pass MUST NOT update the title or body of a task row that is no
    longer a draft, such as one a person converted to an issue, and MUST
    keep writing its fields.

### Requirement PJ12: Take task PRs off the boards

1. A pass MUST NOT add a task PR to any board.
2. A writing pass MUST archive, with `archiveProjectV2Item`, each task PR
   item it stored on a board, the shared `board` included, once, and then
   drop it from the stored state and make no further write for it.
3. On each board, the shared `board` included, the first writing pass
   that runs this change MUST read the board's PR items once with the
   `is:pr` filter and archive each one whose PR a task names as its
   current or an earlier PR under PJ3.6, then record that it did so in
   the board's stored record.

### Requirement PJ13: Set up the task rows

1. `avoozl projects setup` MUST report `Task`, `Group`, `Waits on` and
   `PR` as missing fields when a board lacks one, and offer to add them
   under PJ6.4 and PJ6.6.
2. Setup MUST offer, on the shared `board` and each recorded epic board,
   two views: `Tasks`, a board with `Status` columns and the filter
   `has:Task`, and `Plan`, a table grouped by `Group` with the filter
   `has:Task`. A view with the same name MUST count as present.

### Requirement PJ14: Check the draft calls live

1. A script MUST run, against a throwaway private board, every call PJ9
   to PJ13 use, and record: whether 20 aliased `addProjectV2DraftIssue`
   mutations succeed in one request; how GitHub counts them against its
   content limit, over five such requests a second apart; whether a
   draft takes `Status` and
   text field values; whether a text value of `""` is refused, and whether
   `clearProjectV2ItemFieldValue` clears one; whether
   `updateProjectV2DraftIssue` changes a title and a body; whether a
   field write to an archived item succeeds and leaves it archived; the
   error a write to a deleted item gets, and whether the other mutations
   in that request still apply, and what that request's `data` holds;
   whether a draft's `Task` value reads in a paged item list; whether the
   `has:Task` filter works in an `items(query:)` read and in a view; what
   a converted draft's item reads as; whether a link to an issue or PR in
   a draft's body adds an event to that issue's or PR's timeline; and
   whether a copy made with `includeDraftIssues: false` holds no draft.
2. When an answer differs from §D9, the task MUST change the design and
   the requirement it affects in the same PR.

### Requirement PJ15: Show task rows on this tracker's and Nupp's boards

1. The `mtdowling/avoozl` shared board and each of its recorded epic
   boards MUST have the PJ13 fields and views.
2. A writing pass MUST give every task of a running `mtdowling/avoozl`
   epic a task row, and a check MUST show each row's `Status`, `Task`,
   `Waits on` and `PR` beside the pass's values.
3. The `nupp-lang/nupp` shared board and each of its recorded epic
   boards MUST have the PJ13 fields and views.

## Design

### D1 One field set, written from stored state

The pass already decides each task's row and each spec's landings, and
already edits a state comment when those change. Storing the item IDs and
last values beside them makes a board write a side effect of a row change
with no extra read of the board. A board that a person edits by hand keeps
that edit until the item's next change.

Avoozl writes GitHub's built-in `Status`, so a board's default views and
charts show Avoozl's state with no extra field. GitHub's built-in
workflows also write `Status`, so §D4 turns them off.

`Progress` and `Epic` are text so that a new epic needs no new option,
which would be a field change only a person makes. GitHub's own
`Sub-issues progress` and `Parent issue` fields can't hold these values:
an epic's tasks are checklist lines, not issues, and the sub-issue API
takes only issues.

### D2 What GitHub allows

These answers come from GitHub's documentation and from
`scripts/projects-proof.ts`, which checks them on a throwaway private
board and its copy.

| Question | Answer |
| --- | --- |
| Scope | `project` to write, `read:project` to read |
| Items per board | 50,000, archived ones included |
| Fields per board | 50, built-in ones included |
| PR as sub-issue | No: sub-issues take issues |
| Field types | text, number, date, single and multi select, iteration |
| Views by API | Yes, REST, with `group_by` and board columns |
| Group by a text field | Yes |
| Visibility on create | Not an input; `updateProjectV2` sets `public` |
| Copy | `copyProjectV2` keeps views, fields and workflows |
| Items from several repositories | Yes, and from several owners |
| Default workflows | Six on, five of which set `Status` or close |
| Workflows by API | `enabled` reads; no mutation turns one off |
| 20 aliased mutations | One request; five in a row hit no limit |
| Adding an option | Keeps values only with each existing option's ID |
| Board search by title | `projectsV2(query:)` matches part of a title |

[Built-in automations](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations)
says a new board turns on two workflows that set `Done` when an item
closes and when a PR merges, and that issue status sync is off by
default. On a new user board the API reports six workflows on:
`Item added to project`, `Item closed`, `Pull request merged`,
`Pull request linked to issue`, `Auto-close issue` and
`Auto-add sub-issues to project`. Only the last neither sets `Status`
nor closes an issue, so setup treats the other five as §D4 does. The
GraphQL
[`ProjectV2Workflow`](https://docs.github.com/en/graphql/reference/projects)
object has `enabled`, and the only workflow mutation is
`deleteProjectV2Workflow`, so the API reads which workflows are on but
can't turn one off.
[Copying a project](https://docs.github.com/en/issues/planning-and-tracking-with-projects/creating-projects/copying-an-existing-project)
says a copy keeps views, custom fields and configured workflows, except
auto-add workflows, and none of the items or repository links. A live
copy kept every field, option and view, a view's grouping included. It
also kept the source's five `Status` workflows off, both when
`copyProjectV2` returned and a minute later.

The REST
[views endpoint](https://docs.github.com/en/rest/projects/views) names a
user's ID in its path, but only the login answers. A board view groups
by a text field such as `Epic`.
[`updateProjectV2Field`](https://docs.github.com/en/graphql/reference/mutations#updateprojectv2field)
replaces a field's options: an option sent without its `id` is a new
option, and items that held the old one lose their value. Replacing the
`Status` options this way also turns off each workflow that sets
`Status`, the only way the live run found to turn a workflow off without
a click.
[`projectsV2(query:)`](https://docs.github.com/en/graphql/reference/interfaces#projectv2owner)
matches part of a title, so the PJ2.6 lookup compares each title it finds
with the epic's name exactly.

The
[GraphQL rate limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)
allow 80 content-generating requests a minute. Five requests of 20
aliased field writes each, 100 writes in all, sent a second apart, all
succeeded, so 20 aliased writes don't count as 20 content-generating
requests. One such request and one `rateLimit` read together moved the
primary limit's `used` by at most one point.

### D3 Calls

Each mutation request costs 5 points of GitHub's secondary limit and each
read 1. A pass with a change for a board reads its field IDs once, then
sends its new items and then its field values in requests of up to 20
mutations each.

| Event, per board | Mutations |
| --- | --- |
| Epic board created | 1 read, then 2: copy, visibility |
| Spec issue added | 1, then 3 values |
| Task row added | 1, then up to 5 values |
| Task row `Status` changes | 1 |
| Task lands | 2: row `Done`, spec `Progress` |

§D10 counts the task rows' writes for a 20-task epic.

### D4 Built-in workflows and visibility

A default workflow would mark a merged task PR `Done` before the pass
verifies its landing, and `Auto-close issue` would close a spec issue
when its `Status` changes. Since the API can't turn a workflow off, setup
reads each board's workflows and prints the clicks: open the board,
click the menu in the top right, click **Workflows**, and for each
workflow it names, open it and switch it off. It prints the same path to
**Sync with issue status** under "Statuses". The workflows that set
`Status` or close an issue are `Item added to project`, `Item reopened`,
`Item closed`, `Pull request merged`, `Pull request linked to issue`,
`Code changes requested`, `Code review approved` and `Auto-close issue`.

An epic's board is a copy of the shared board, so it starts with the
shared board's fields, views and workflow settings, and needs no setup.
Copying also means a pass creates a board with two mutations and no field
or view changes.

Creating a board is a high-risk job. With sync on, the policy is the
owner's approval for the pass to create epic boards, so a pass needs no
terminal question. Every other change to a board's settings, including
the visibility of a board Avoozl didn't create, stays a person's step in
setup, which asks in the terminal as the gate's `--require` does. The
epic skill tells agents not to run setup.

Avoozl sets visibility only on a board it creates and, in setup, on a
board the policy names. Boards always follow the tracker repository: a
public tracker such as `mtdowling/avoozl` or `nupp-lang/nupp` gets public
boards, and a private planning repository that tracks a public code
repository gets private boards, shared and per-epic. No setting makes a
private tracker's board public. A public board in a private tracker's
policy would show private specs, so the pass refuses to write to it and
raises one Needs you row instead.

### D5 Boards for this repository and Nupp

`mtdowling/avoozl` uses
[project 3 "Avoozl"](https://github.com/users/mtdowling/projects/3),
owned by the user `mtdowling`. It is empty, and setup makes it public.
`nupp-lang/nupp` gets a new public board owned by the organization
`nupp-lang`. Its team board, organization project 2, holds 138 items and
its own `Status` values, which Avoozl would overwrite, so Avoozl never
names it. Each board lives with the repository it tracks. The Nupp policy
lives on `core-dev` in `nupp-lang/nupp`, outside this tracker's
destinations, so its change is a manual task whose evidence is the merged
Nupp PR.

### D6 Order

The longest chain has five tasks: the live proof, the pass code, a
person's board setup, the policy that turns sync on, and the live check.
Each needs the one before it, since the policy is safe to merge only once
the board has its fields and its workflows are off, and a live check
needs a pass with sync on.

### D7 Test plan

Each case runs a pass over an isolated fixture with a fake GitHub and a
compiled plan.

| Case | Expected |
| --- | --- |
| No `projects` | no Projects call anywhere |
| Unknown key or bad URL | policy error |
| `visibility` key | policy error |
| Private tracker | boards created private |
| Public tracker | boards created public |
| Public board, private tracker | no write, one Needs you row |
| First claim | spec issue added, `Todo` then `In progress` |
| New epic | board copied, visibility set, URL recorded |
| Second pass, same epic | no board created |
| Board with the epic's title exists | recorded, none created |
| `epicBoards` false | only the shared board |
| Task PR opened | row's `PR` set, no PR item added |
| Checks run | one write, `In review` |
| Second pass, same rows | no Projects call |
| Landing verified | row `Done`, spec `Progress` advances |
| Board and epic board | same values on both |
| Board lacks `Epic` | other values written, warning |
| Projects error | landing goes on, warning, retry in an hour |
| Paused or read-only | no Projects write, no board created |
| Setup without `project` scope | names the scope, no other call |
| Setup without a terminal | no change, prints the command |
| Setup with a workflow on | prints the clicks, exits 1 |

### D8 One draft row per task

A board that lists only spec issues and task PRs hides every task that
has no PR yet: unstarted, waiting, blocked and manual tasks. On
2026-12-06 the `multi-task-pr` epic board,
[project 14](https://github.com/users/mtdowling/projects/14), held its
spec issue and 4 PRs and none of the spec's other tasks. A task row puts
every task on its epic's board from the first pass, with the plan's shape
in `Group` and `Waits on`.

A task row is a draft issue. A draft lives only in its project, so a row
makes no repository issue, sends no notification and links to no
repository. A repository issue per task is what the issue-state spec's
one issue per spec replaced, and it would notify watchers on each change.
A draft also belongs to at most one project, so task rows go only on the
epic's own board, and the shared board holds only spec issues.

Each task appears once. Its PR gets no item: the row's `PR` field and
body name it, and the row's `Status` follows the PR's row kind under
PJ3.1. This changes the shared board too: today it gains each task PR,
and after this change it gains none and archives the ones it has. A
board's `Specs` view already shows only issues, so it keeps working.

| Task state | `Status` | `Waits on` | `PR` |
| --- | --- | --- | --- |
| Prerequisite not landed | `Todo` | its ID | none |
| Ready, unclaimed | `Todo` | none | none |
| Manual, unticked | `Todo` | none | none |
| Claimed, worker running | `In progress` | none | none |
| Draft PR open | `In progress` | none | URL |
| Checks, review or queue | `In review` | none | URL |
| Conflict, stop or held | `Blocked` | none | URL |
| Landing verified | `Done` | none | URL |

PJ3.1 names each row kind a `row()` call in `src/pass.ts` makes today,
and an unnamed kind writes nothing rather than a guess. `Blocked` stays
a row the pass can't move on its own, such as `human-host`, where a
worker's provider waits on a person, so a task waiting for a
prerequisite stays `Todo`, and `Waits on` says what it waits for. As each
prerequisite lands, `Waits on` drops its ID, so `Todo` with no `Waits on`
reads as ready.

`Group` holds the innermost group's ID, such as `pj-build`, because that
group's tag decides the order inside it. A task in no group gets no
value, so the `Plan` view lists it under GitHub's "No Group".

A set of tasks in one PR under the multi-task-pr spec gives each member
row the set's PR, since MT9.1 already shows each member's row with the
lead's phase and the set's PR. A member dropped under MT7 goes back to
its own row kind and loses its `PR` value. A stacked task under the
stacks spec has its own PR, shows `In progress` while `stacked`, and
lists the task below it in `Waits on` until that one lands.

The shared board gets the `Task`, `Group`, `Waits on` and `PR` fields and
the `Tasks` and `Plan` views even though it holds no task rows. Each new
epic board is a copy of it, and `copyProjectV2` keeps fields and views,
so a new epic board starts set up. A board that lacks `Task` gets no rows
under PJ10.7, because a row without `Task` can't be adopted under PJ11.4
after a lost state and would be added twice.

Rows are matched by `Task` and `Epic` when a state is lost, since two
trackers may name the same board under PJ1.3 and a task ID is unique only
within a tracker. A spec moved to another epic leaves its rows on the old
board; a person archives them.

A GraphQL answer with errors makes the GitHub layer throw today, and a
pass stores an add's item ID only after its request returns. Without
PJ11.9, one failed alias in a request of 20 adds would leave up to 19
drafts with no stored ID and no `Task` value, which the next pass adds
again.

### D9 Draft rows on GitHub

These answers come from GitHub's documentation. PJ14 checks the ones
marked "proof" on a throwaway private board.

| Question | Answer |
| --- | --- |
| Make a row | `addProjectV2DraftIssue`: `projectId`, `title`, `body` |
| Change its title or body | `updateProjectV2DraftIssue` with the draft's ID |
| What a draft holds | title, body, assignees, custom fields |
| Notifications | none until converted to an issue |
| Archived items in a read | `items(archivedStates:)`; default unarchived |
| Pause between mutations | at least one second |
| Projects per draft | one |
| Archive | `archiveProjectV2Item`; archived items count to 50,000 |
| Clear a value | `clearProjectV2ItemFieldValue` takes text fields |
| Copy without drafts | `copyProjectV2` takes `includeDraftIssues` |
| Filter task rows | `has:Task`; `is:draft` also matches draft PRs |
| View columns | REST `vertical_group_by`; `group_by` for a table |
| 20 aliased draft adds | proof |
| Empty text value | proof |
| Write to an archived item | refused: "The item is archived and cannot be updated" |
| Write to a deleted item | proof |
| Content limit for draft adds | proof |
| `has:Task` in `items(query:)` | proof |
| Converted draft | proof |
| Timeline event from a body link | proof |

The GraphQL
[Projects reference](https://docs.github.com/en/graphql/reference/projects)
lists `addProjectV2DraftIssue` with `projectId`, `title`, `body` and
`assigneeIds`; `updateProjectV2DraftIssue` with `draftIssueId`, `title`,
`body` and `assigneeIds`; `archiveProjectV2Item` and
`deleteProjectV2Item` with `projectId` and `itemId`; and
`clearProjectV2ItemFieldValue`, which clears text, number, date and
single select values among others. Its `DraftIssue` object says a draft
"can be linked to only one project", and `CopyProjectV2Input` has
`includeDraftIssues`, which `src/epic-boards.ts` already sets to `false`.
[Adding items to your project](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-items-in-your-project/adding-items-to-your-project)
says drafts "exist only in your project", hold a title, body, assignees
and custom fields, and notify nobody, even when assigned or mentioned,
until converted to an issue, so PJ9.2 forbids converting one.
The
[GraphQL rate limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)
say to "pause at least 1 second between mutative requests", and warn
that requests sent while limited "may result in the banning of your
integration", so PJ11.2 spaces mutation requests a second apart. The
`ProjectV2.items` connection takes `archivedStates`, which by default
returns only items that are not archived, and `query`, a filter.
[Archiving items](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-items-in-your-project/archiving-items-from-your-project)
says a project holds at most 50,000 items "across both active views and
the archive page", so an archived PR row still counts.
[Filtering projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/filtering-projects)
lists `has:FIELD`, and says `is:draft` "will show draft issues and draft
pull requests", so the views filter on `has:Task`. The REST
[views endpoint](https://docs.github.com/en/rest/projects/views) takes
`filter`, `group_by` and `vertical_group_by`. The fields doc
[About text and number fields](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-text-and-number-fields)
says nothing of links in a text value, so the row's body carries a link
to the PR as well as the `PR` field.

[Managing visibility](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-your-project/managing-visibility-of-your-projects)
says a project item from a private repository shows only to people with
access to that repository. A draft belongs to no repository, so anyone
who can see the board sees its rows. A row holds only what the spec file
holds, the task's title and ID, plus links, so it shows nothing the
tracker repository doesn't, as long as the board has the tracker's
visibility under PJ1.4. A private tracker's board stays private, and the
docs tell its owner that people they share the board with see task
titles even without access to the repository.

### D10 Calls for task rows

Rows ride the calls a pass already makes. Every read and write goes
through the GitHub layer under PJ4.1, which waits out GitHub's rate limit
and records when to resume (`src/poll-cache.ts`, `observeLimit`), and a
failed board rests an hour under PJ4.6. Avoozl has no separate write
pacer. The board read that adds rows also pages the board's task rows,
100 at a time, for PJ11.4. PJ12.3 pages each board's PR items once.

For a 20-task epic in which every task is in a group and 15 tasks wait on
another, with no repair round:

| Pass | Reads | Mutations | Requests |
| --- | --- | --- | --- |
| First pass | 2 | 20 adds, 95 values | 1 + 5 |
| Each claim | 0 | 1 `Status` | 1 |
| Each PR opened | 0 | `PR`, body | 1 |
| Each move to review | 0 | 1 `Status` | 1 |
| Each landing | 0 | `Status`, spec `Progress`, dependents' `Waits on` | 1 |

The first pass sends 115 mutations in 6 requests. Over its life the epic
then makes 20 claim writes, 40 PR and body writes, 20 review moves, 20
`Done` values and 15 `Waits on` clears, 115 more, for about 230 task row
mutations on the epic's board. The spec issue's 20 `Progress` writes on
each board are the same as today. A pass with fewer than 21 changes for
a board sends one mutation request to it. At 5 points a mutation request
and 1 a read, the first pass costs 32 points of GitHub's secondary
limit. Today the same epic's task PRs cost about 6 mutations each, an
add, 2 values and 3 `Status` moves, on each of two boards, about 240.
Each repair round or conflict adds one `Status` write per move. The rows
keep `Epic`, 20 values in the first pass, because PJ11.4 adopts by it.

The cost grows by about 5.75 mutations per task, so an epic of about 90
tasks sends about 520 mutations in its first pass. If each draft add
counts against GitHub's content limit of 500 an hour, that pass reaches
the limit and the GitHub layer waits it out; PJ14.1 measures how they
count.

Archiving PR items runs once per board: one page of reads per 100 PR
items and one mutation per archived item, 20 to a request. Project 14
would archive 4 items on its own board. Project 3, the shared board, held
27 PR items on 2026-12-07.

### D11 Test plan for task rows

Each case runs a pass over an isolated fixture with a fake GitHub and a
compiled plan, and counts the fake's calls.

| Case | Expected |
| --- | --- |
| New epic of 20 tasks | 20 drafts in 1 request, values in 5 |
| Second pass, same rows | no Projects call |
| Shared board | spec issues only, no draft |
| `epicBoards` false | no draft anywhere |
| Task claimed | 1 write, `In progress` |
| PR opened | `PR` and body in 1 request, no PR item |
| Prerequisite lands | dependent's `Waits on` drops it |
| Last prerequisite lands | `Waits on` cleared |
| Set of 3 tasks | 3 rows, each with the set's PR |
| Member dropped | its `PR` cleared |
| Stacked task | `In progress`, waits on the task below |
| Each PJ3.1 row kind | its `Status`; unnamed kind writes none |
| Revision adds a task | 1 new row |
| Revision renames a title | 1 `updateProjectV2DraftIssue` |
| Revision removes a task | row archived, stored row dropped |
| Removed task, no work | row archived, then released |
| Stored rows lost, drafts on board | drafts adopted, none added |
| Lost state, archived row | archived row adopted, none added |
| Another epic's row with the same `Task` | not adopted |
| Draft adds, one alias fails | the others stored, no draft added twice |
| Deleted row | stored row dropped, row added after the rest |
| Archived row | not written, not restored, no row added |
| Converted row | fields written, no draft update |
| Stored PR items | archived once, never written again |
| Shared board's replaced PR items | archived from the `is:pr` read |
| Board lacks `Task` | no row added, warning |
| Board lacks `Group` | row added, warning |
| Landed task in its short form | keeps its row |
| Two mutation requests | at least one second apart |
| Draft PR in a `conflict` row | `Blocked` |
| Public board, private tracker | no draft, one Needs you row |
| Setup, deleted row | asks, then drops its stored row |
| Setup views | offers `Tasks` and `Plan` |

### D12 Order for task rows

The task row tasks follow `pj-live` in the task list, since they change
what the boards hold that `pj-live` checks. The live proof goes first,
since its answers can change §D9 and the requirements. The pass code,
setup and docs then build in parallel. A person runs setup on this
tracker's boards and on Nupp's boards, in parallel, before the live
check, which needs this tracker's fields and views in place. Until setup
runs on a board, it lacks `Task` and gets no task rows under PJ10.7.

## Tasks

- [ ] `pj-start` Check the calls and read the policy (**PARALLEL**)
  - [ ] `pj-proof` Check the Projects calls live [PJ7.1, PJ7.2] (§D2, §D3)
    - `scripts/projects-proof.ts --owner LOGIN --repo OWNER/SCRATCH` asks
      in the terminal, creates a private throwaway board and a copy of
      it, runs the calls and prints each PJ7.1 answer. It deletes nothing
      and prints the board URLs.
    - The PR body shows the output and the GitHub docs each answer
      matches.
  - [ ] `pj-policy` Read the `projects` policy [PJ1.1, PJ1.2, PJ1.3, PJ1.4] (§D4, §D7)
    - A policy with `board`, `epics` and `epicBoards` loads, and an
      unknown key such as `visibility`, a non-project URL or an unknown
      epic fails to load.
    - A fixture with no `projects` makes no Projects call in a pass,
      `status` or `setup`.
    - The board visibility is the tracker repository's visibility.
- [ ] `pj-build` Build Projects sync (**PARALLEL**)
  - [ ] `pj-docs` Document Projects sync [PJ1.1, PJ1.4, PJ1.5, PJ2.1, PJ2.2, PJ2.5, PJ3.1, PJ3.2, PJ6.1, PJ6.6, PJ6.7] (§D1, §D2, §D4)
    - `docs/github-workflow.md` describes `projects`, what each board
      holds, epic boards, the field values, the workflows to turn off and
      setup, and links to GitHub's docs.
    - The epic skill tells agents not to run `projects setup`.
  - [ ] `pj-sync` Keep items current [PJ2.1, PJ2.2, PJ2.3, PJ2.4, PJ3.1, PJ3.2, PJ3.3, PJ3.4, PJ3.5, PJ3.6, PJ4.1, PJ4.2, PJ4.3, PJ4.4, PJ4.5, PJ4.6, PJ5.1, PJ5.2] (§D1, §D3, §D7)
    - The §D7 pass cases for items and fields pass, each counting the
      fake GitHub's calls.
    - A rebuilt task PR's old item gets no write.
  - [ ] `pj-epic-boards` Create a board for each epic [PJ1.4, PJ1.5, PJ2.5, PJ2.6, PJ4.5] (§D3, §D4, §D7)
    - The §D7 new epic, second pass, existing title, `epicBoards` false
      and paused cases pass.
    - A created board gets the shared board's owner and the board
      visibility.
    - The §D7 private tracker, public tracker and public board cases
      pass.
  - [ ] `pj-setup` Add `projects setup` [PJ6.1, PJ6.2, PJ6.3, PJ6.4, PJ6.5, PJ6.6, PJ6.7, PJ6.8] (§D2, §D4, §D7)
    - Setup reports a board's owner, visibility, item count, missing
      fields and options, issue status sync and the workflows that are
      on.
    - Without the `project` scope it names the scope and makes no other
      call. Without a terminal it changes nothing.
    - `--create` asks, then creates the board, sets its visibility and
      prints the policy line.
    - A workflow that is on prints the clicks and exits 1.
- [ ] `pj-on` Turn sync on for this repository and Nupp (**PARALLEL**)
  - [ ] `pj-avoozl` Sync this repository
    - [x] `pj-avoozl-board` Set up the `mtdowling/avoozl` board (**MANUAL**)
      - A person runs `avoozl projects setup --repo mtdowling/avoozl` on
        project 3, confirms each field,
        option, view and the change to public, and turns off each
        workflow it names.
      - Setup then exits 0 and reports the board public.
    - [ ] `pj-avoozl-policy` Turn sync on in this tracker [PJ8.1, PJ8.3] (§D5)
      - `.github/avoozl-toolkit.json` names project 3, and
        `avoozl projects setup` exits 0 and reports it public.
  - [x] `pj-nupp` Sync Nupp [PJ8.2, PJ8.3] (§D5) (**MANUAL**)
    - A person runs `avoozl projects setup --repo nupp-lang/nupp --create
      nupp-lang`, confirms each field, option and view, and turns off each workflow it names.
    - A merged `nupp-lang/nupp` PR into `core-dev` adds `projects` to its
      `.github/avoozl-toolkit.json`, naming the new board, and setup
      exits 0.
- [ ] `pj-live` Show a live Status in both trackers [PJ8.4] (§D5, §D6)
  - `scripts/projects-check.ts --repo OWNER/TRACKER` reads each board and
    prints each spec issue's `Status` beside the pass's value, and exits 1
    on a difference.
  - The PR body shows it passing for `mtdowling/avoozl` and
    `nupp-lang/nupp`, each with a spec issue whose `Status` a pass set on
    the shared board and its epic's board.
- [ ] `pj-rows-proof` Check the draft calls live [PJ14.1, PJ14.2] (§D9, §D10)
  - `scripts/projects-proof.ts --rows --owner LOGIN` asks in the terminal,
    creates a private throwaway board, runs the calls and prints each
    PJ14.1 answer. It deletes nothing it didn't create for the check and
    prints the board URL.
  - The PR body shows the output and the GitHub docs each answer matches.
- [ ] `pj-rows-build` Build task rows (**PARALLEL**)
  - [ ] `pj-rows-docs` Document task rows [PJ2.1, PJ2.2, PJ9.1, PJ9.2, PJ9.3, PJ10.3, PJ10.4, PJ10.5, PJ12.1, PJ13.2] (§D8, §D9)
    - `docs/github-workflow.md` describes task rows, their fields and
      `Status` values, the `Tasks` and `Plan` views, that task PRs get no
      item, and that people who can see a private board see its task
      titles, and links to GitHub's docs.
  - [ ] `pj-rows-sync` Keep one draft row per task [PJ2.1, PJ2.2, PJ2.4, PJ3.1, PJ9.1, PJ9.2, PJ9.3, PJ9.4, PJ9.5, PJ10.1, PJ10.2, PJ10.3, PJ10.4, PJ10.5, PJ10.6, PJ10.7, PJ11.1, PJ11.2, PJ11.3, PJ11.4, PJ11.5, PJ11.6, PJ11.8, PJ11.9, PJ11.10, PJ12.1, PJ12.2, PJ12.3] (§D8, §D10, §D11)
    - The §D11 pass cases pass, each counting the fake GitHub's calls.
    - A 20-task epic's first pass sends 20 draft adds in one request and
      its values in five, each mutation request at least one second
      after the one before.
    - No pass adds a PR to any board, and each task PR item on each
      board, the shared board included, is archived once.
    - A draft add request in which one mutation fails stores the other
      drafts, and the next pass adds only the failed one.
  - [ ] `pj-rows-setup` Set up task row fields and views [PJ6.4, PJ11.7, PJ13.1, PJ13.2] (§D9, §D11)
    - Setup reports a board that lacks `Task`, `Group`, `Waits on` or
      `PR`, and offers to add each one and the `Tasks` and `Plan` views.
    - Setup reports deleted and archived task rows, and after a yes drops
      the stored rows of the deleted ones.
    - The §D11 setup cases pass.
- [ ] `pj-rows-on` Turn task rows on for this repository and Nupp (**PARALLEL**)
  - [ ] `pj-rows-avoozl` Show task rows for this repository
    - [ ] `pj-rows-boards` Set up this tracker's boards for task rows [PJ15.1] (**MANUAL**)
      - A person runs `avoozl projects setup --repo mtdowling/avoozl`,
        confirms each new field and view on project 3 and each recorded
        epic board, and setup then exits 0.
    - [ ] `pj-rows-live` Show task rows on a live epic board [PJ15.2] (§D12)
      - `scripts/projects-check.ts --rows --repo mtdowling/avoozl` prints
        each task row's `Status`, `Task`, `Waits on` and `PR` beside the
        pass's values, and exits 1 on a difference or a task with no
        row.
      - The PR body shows it passing for a running epic with an
        unclaimed, a waiting and a landed task.
  - [ ] `pj-rows-nupp` Set up Nupp's boards for task rows [PJ15.3] (§D12) (**MANUAL**)
    - A person runs `avoozl projects setup --repo nupp-lang/nupp`,
      confirms each new field and view on Nupp's shared board and each
      recorded epic board, and setup then exits 0.
