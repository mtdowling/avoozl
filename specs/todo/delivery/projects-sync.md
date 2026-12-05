---
repo: self
category: Delivery
coverage: required
---

# Show spec issues and task PRs on GitHub Projects

A tracker can name a shared GitHub Projects board, and each epic gets a
board of its own. Each writing pass keeps the spec issues and task PRs on
those boards current. A board shows each item's status, each spec's
progress and the epic each task PR belongs to.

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
issue. When the pass claims `union-fixtures`, the `union-mapping` spec
issue moves to `In progress` on both boards. When the worker opens PR
#34, the next pass adds it with `Epic` set to `union-mapping`. While its
checks run it shows `In review`. Once the pass verifies its landing, the
PR shows `Done` and the spec issue's `Progress` reads `2/5`.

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
   drives, and each task PR bound to one of its tasks. A spec that no
   pass drives after sync is turned on MUST NOT be added.
2. An epic's board MUST hold the epic's spec issues, its included child
   specs' issues among them, and the task PRs of all those specs.
3. An item on several boards MUST get the same field values on each.
4. Avoozl MUST NOT add any other issue or PR, or remove an item.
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

1. Each item MUST carry GitHub's built-in `Status` field. A task PR's
   `Status` MUST be `In progress` while its row is `running`, `dispatch`,
   `repair` or `stacked`; `In review` while its row is `checks`,
   `base-update`, `queued`, `landing`, `review`, `human-review` or
   `human-merge`; `Blocked` while its row is `conflict`, `configuration`
   or `held` or its task is stopped; and `Done` once the pass verifies its
   landing.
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
4. Setup MUST offer to add each missing field and option, and two views:
   `Specs`, a table of issues, and `Task PRs`, a board of PRs with
   `Status` columns grouped by `Epic`. Adding an option MUST send each
   existing option with its ID, so items keep their values.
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
| Field types | text, number, date, single select, iteration |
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
| Task PR added | 1, then 2 values |
| Task PR `Status` changes | 1 |
| Task lands | 2: PR `Done`, spec `Progress` |

An epic of 10 tasks on its own board and the shared board makes about 150
mutations over its life, spread over the passes that change something.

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
| Task PR opened | PR added with `Epic`, `In progress` |
| Checks run | one write, `In review` |
| Second pass, same rows | no Projects call |
| Landing verified | PR `Done`, spec `Progress` advances |
| Board and epic board | same values on both |
| Board lacks `Epic` | other values written, warning |
| Projects error | landing goes on, warning, retry in an hour |
| Paused or read-only | no Projects write, no board created |
| Setup without `project` scope | names the scope, no other call |
| Setup without a terminal | no change, prints the command |
| Setup with a workflow on | prints the clicks, exits 1 |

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
    - [ ] `pj-avoozl-board` Set up the `mtdowling/avoozl` board (**MANUAL**)
      - A person runs `avoozl projects setup --repo mtdowling/avoozl` on
        project 3, confirms each field,
        option, view and the change to public, and turns off each
        workflow it names.
      - Setup then exits 0 and reports the board public.
    - [ ] `pj-avoozl-policy` Turn sync on in this tracker [PJ8.1, PJ8.3] (§D5)
      - `.github/avoozl-toolkit.json` names project 3, and
        `avoozl projects setup` exits 0 and reports it public.
  - [ ] `pj-nupp` Sync Nupp [PJ8.2, PJ8.3] (§D5) (**MANUAL**)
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
