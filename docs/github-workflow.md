# GitHub workflow

A merged spec PR authorizes implementation. Each `advance` reads the
approved spec and current GitHub state, reconciles the epic once and exits.

```sh
avoozl status --list
avoozl advance union-mapping --session "$SESSION_ID" --json
avoozl status union-mapping --json
```

## Configure the tracker

Commit `.github/avoozl-toolkit.json` on the default branch of the repo that
holds the specs. For example, this policy lets a person merge routine PRs
with a passing `test` check and one independent review.

```json
{
  "specsPath": "specs",
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "test"
      ]
    }
  }
}
```

Each destination SHALL name its repository, base branch and at least one
independent check. Use the exact check name or status context that CI
reports on the PR head. `reviews` defaults to 1 and `landing` to `human`.
`method` names how task PRs land, as `merge`, `squash` or `rebase`, and
defaults to `merge`. Choose one the repository's merge settings allow.
`lenses` adds agent reviews as required checks, and `reviewRounds` caps
the review rounds a task gets, both described in
[Review with lenses](#review-with-lenses). `prompts` adds tracker text
to a worker's entry for each work event, described in
[Add prompt hooks](#add-prompt-hooks). `queueJump`, default `auto`, and
`queueJumpUnblocks`, default 3, set when a PR may
[jump a merge queue](#jump-a-pr-to-the-front-of-the-queue).
`queueCap`, default `auto`, sets how many entries a
[merge queue holds](#cap-the-entries-in-a-queue).
`tasksPerPull`, default 8, caps the tasks that
[land in one PR](#land-related-tasks-in-one-pr).
Use `reviewers` for eligible logins and `reviewRoles` to require an approval
from each named group. `tasks` overrides `checks`, `reviews`, `reviewers`,
`reviewRoles`, `landing`, `reviewRounds`, `prompts` and `tasksPerPull` by
task ID. A
`squash` destination can [stack](#stack-a-task-on-its-prerequisites-pr)
a task's PR on its prerequisite's open PR. The SDK example requires a
human merge for the design and permits automatic implementation merges.
See the [example policy](../pilot/.github/avoozl-toolkit.json).

`projects` shows the tracker's spec issues and a row for each task on
GitHub Projects boards, described in
[Show work on GitHub Projects](#show-work-on-github-projects).

For a private tracker with a public destination, set `shareTaskText` on
that destination only if the team intends to share its task text there.

`branch` names each task's branch in that destination. The template uses
`{spec}`, `{task}` and `{login}`, where `{login}` is the claim holder's
GitHub login. It defaults to `avoozl/{spec}/{task}`. With
`"branch": "{login}/{task}"`, Alice's claim on `union-fixtures` is assigned
the branch `alice/union-fixtures`. A template must contain `{task}`, so each
branch names one task. `avoozl validate` reports `claim.invalid-id` for a
template without `{task}` or one that expands to a name Git rejects, such as
`a..b`.

`labels` names the tracker's two labels. `labels.spec` marks each spec
issue and defaults to `spec:deliver`. `labels.paused` pauses a spec and
defaults to `spec:paused`. `avoozl setup` creates both. It warns when a
name already sits on issues or PRs with no spec marker. Pick another name
then, so the label means only one thing.

```json
{
  "labels": {
    "spec": "plan:run",
    "paused": "plan:hold"
  }
}
```

## Approve and claim work

1. Merge the spec PR into `specsBranch` (the tracker's default branch unless
   configured). The first pass binds the assignment to the approved commit.
   GitHub's normal review and merge rules govern approval. Checkbox changes
   preserve the approved text. A material revision needs a merged PR. When
   a commit pushed without a PR changes approved text, each task's
   `approval` row names that commit. Revert it to restore the approval, or
   open a PR with the change and merge it to approve the revision. A
   task's own text is its task line, refs included, and its acceptance
   bullets, with each run of whitespace read as one space; its box is not
   part of it. A verified landing stays done after a later revision that
   keeps its own text, and reopens after one that changes it, as described
   in [Verify a landing](#verify-a-landing). An active claim keeps working
   when its claim records the same task text. A claim with changed
   text and no pushed work, meaning no commit past its start on its
   branch or in an open PR, is released on the next writing pass, and the
   task is claimed again for the new text on the same branch. A claim with
   changed text and pushed work keeps its claim while a writing pass stops
   its worker, as described in
   [Revise a task with pushed work](#revise-a-task-with-pushed-work). A
   claim with a changed destination, with or without pushed work, waits on
   an `approval` row asking a person to reconcile the changed assignment
   with its existing claim. A revision that gives a claimed task a
   prerequisite without a verified landing
   [holds the task](#hold-a-task-that-gains-a-prerequisite).
2. Start a laptop watch or wake the [external runner](external-runner.md).
   `status --list` discovers root epics with approval or recorded work.
   It skips completed epics while the specs directory is unchanged. Use
   `status SPEC` or `graph SPEC` to inspect a completed epic by name.
   `status` reads the evidence. `advance` opens or adopts one spec issue
   for each spec. A task gets no issue of its own. Preserve the
   identifying marker in the issue body. A writer can pause the spec by
   adding the paused label to its spec issue, or one task with a
   [stop command](#steer-a-task-by-comment).
3. A spec is available to any GitHub writer in its tracker and
   destination. Assign the spec issue to choose which logins drive it.
   `--mine` limits a laptop session to specs whose issue is assigned to
   its login. From the tracker, `--destination OWNER/SDK` limits pickup to
   one destination. `--only TASK`, repeatable, limits a laptop pass to
   those leaves, as described in
   [Advance selected tasks](#advance-selected-tasks).
4. Each pass claims up to `maxClaims` new tasks (default 4). It favors work
   that unblocks more open tasks, then longer dependency chains, then file
   order. The assignment includes the task, approval, criteria, destination,
   expanded `branch`, claim `generation` and verified prerequisite commits.
   A second session can take a different ready task while the first
   continues working.

### Advance selected tasks

A laptop session that follows one change names its leaves with `--only`.

```sh
avoozl advance release-tools --session local-drive \
  --only linux-package --land linux-package
```

Each `--only` names a leaf task ID in the form `avoozl validate` reports.
An unknown ID, a group ID, `--only` with `--runner` or `--only` without a
spec name fails before the pass writes anything. The pass still reads the
whole epic's prerequisites and claims. Only a selected leaf gets a claim,
a stack link, an assignment, a repair or conflict round, a lens review
entry, a base update, a stack rebase, auto-merge or a merge. A selected
leaf that isn't ready and can't
[stack](#stack-a-task-on-its-prerequisites-pr) keeps its
`prerequisites` row, which names the tasks it waits on.

Every other task still gets the actions that hold or stop work. The pass
records commands, sends `stop` requests and holds, releases claims, turns
off auto-merge on PRs it doesn't land, and writes the state comment and
checklist. An unselected row reads "Select TASK with --only to advance
it."

`--only` authorizes no landing. A selected leaf lands only when `--land`
names it or is `'*'`. With `--only`, `--land '*'` merges no final
integration or progress PR. A pass without `--only` advances every task.

## Track work on the spec issue

The spec issue body lists the spec's tasks as a checklist in file order.
Each line gives the task ID, its title from the approved spec, the holder's
login while claimed and the PR number once the task has one. Above the
checklist, the body links the PR that approved the revision Avoozl works
from and the spec file at that commit. A revision pushed with no PR links
its commit instead. A folder spec links its folder.

```markdown
- Spec: [specs/todo/sdk/union-mapping.md](https://github.com/example/widget-plans/blob/4f2c9e1a7b3d5c6e8f9a0b1c2d3e4f5a6b7c8d9e/specs/todo/sdk/union-mapping.md) at `4f2c9e1a7b3d`
- Approved by #28

- [x] `union-design` Design the union mapping (#31)
- [ ] `union-fixtures` Generate fixtures, claimed by @alice (#34)
- [ ] `union-release` Publish the release notes
```

`advance` ticks a box when it verifies the task's landing, and only then. A
manual task's box is ticked by its person's commit. A pass edits the body
only when a line changes and keeps the marker line and any text a person
adds outside the checklist and the revision links. Unticking a landed task's box on the spec issue
changes nothing: the next pass ticks it again. To reopen a landed task,
untick its box in the spec file, as described in
[Verify a landing](#verify-a-landing).

A writing pass closes the spec issue as completed once every task of its
spec is verified done. When the spec later has a task with no verified
landing, because an approved revision added it or an untick reopened one,
the next writing pass reopens the issue. A revision of a spec it includes
counts for it too. It reopens at most once per approved spec commit or
untick commit, whichever is newest, so a person who closes it again at
that commit keeps it closed. A spec issue closed
as not planned stays closed.

Every writing pass rewrites the checklist from the approved plan and the
stored landings, holders and PRs, including on a paused epic. A paused
pass makes no other write, so a revision merged during a pause shows its
new task IDs, its PR and its spec link on the next pass, in the same
body edit. A line shows a holder only for a current
claim on that task ID, so the claim of a
[removed task](#clean-up-a-removed-task) shows on no line. To rewrite the
checklists of every spec issue in an epic now, without a pass that could
dispatch, run `handoff --refresh`.

```sh
avoozl handoff union-mapping --refresh --session "$SESSION_ID"
```

A refresh works on a paused or running epic and reports the issues it
edited. It edits only spec issue bodies, under the same rules as a pass,
and skips an issue with the paused label. It claims, releases,
dispatches and comments on nothing. It needs a session with write access
to the tracker or the configured runner identity.

Comments on the same issue hold the state. State comments pack the spec's
task states in task ID order, each up to 60,000 characters, so a change to
one task edits one comment. The root spec's issue also carries one epic
comment with the epic's state and, for an unattended epic, an hourly
heartbeat. Each comment shows a short summary, with the state in an
`avoozl:state` HTML comment below it. A pass edits a comment only when its
stored fields change.

```markdown
**Avoozl state** for spec `union-mapping`:
- `union-design`: phase `done`, landed 08cd1166f
- `union-fixtures`: phase `running`, attempt `6b8e567d-c65c-42ad-a10d-b0e87044fc49`
```

A landed task keeps a short state: its phase, wait history, landing
receipt, claim, branch, generation, the approved revision of
each spec and the destination fields health and integration read. Its
attempt ID, session, start, approval, prerequisites, event times and repair
rounds go. A full state saved before this reads the same and shortens on
the next save. When a state comment has room again, it takes back tasks
from the spec's next state comment, and an emptied one is deleted. Stored
state holds only task IDs, commit SHAs, enum
values, times, numbers, GitHub logins, tracker or destination URLs and IDs
of at most 200 characters. A write with any other field fails before it
reaches GitHub, and the pass reports a `configuration` row naming the
field. Anyone who can read the issue can read these comments and their
edit history.

## Claim a task by ref

A claim is a Git ref in the tracker named
`refs/avoozl/claims/<spec>/<task>/<generation>`. To claim a task, a pass
creates a parentless commit on Git's empty tree whose message holds the
claim record in an `avoozl:claim` block: the task, generation, session,
attempt, start, task text digest, branch and holder login. It then creates
the ref for the task's next generation at that commit.

```sh
gh api repos/example/widget-plans/git/matching-refs/avoozl/claims/ --jq '.[].ref'
```

```text
refs/avoozl/claims/union-mapping/union-fixtures/3
```

GitHub refuses to create a ref that already exists, so the session whose
create succeeds holds the claim. A session whose create fails reads the
ref. A ref at a commit that records its own attempt means it holds the
claim, a ref at any other commit means the task is taken, and a missing
ref means it retries. The next generation is one more than the highest
generation among the task's claim refs and its stored claims. The recorded
attempt, login and session or run ID let the next pass recognize work
already in flight. An idle or disconnected holder keeps its claim.

A pass reads every claim with one matching-refs call on
`refs/avoozl/claims/` per tracker. A default clone fetches only branches
and tags, and GitHub's branch and tag lists don't show `refs/avoozl/`, so
clones and branch lists carry no claims. A private tracker keeps its
claim refs private.

A release records the release and its reason on the task's state, then
deletes the claim ref. When a task's landing is verified, a pass records
the landing on the task's state, then deletes its claim ref. A pass also
deletes any leftover claim ref whose generation the state records as
released or landed. A finished task leaves no ref. Before landing a PR, a
pass checks that its claim ref exists and points at the claim commit its
attempt recorded.

Branch and tag rulesets don't match `refs/avoozl/`, so any login with
write access to the tracker can create or delete a claim ref. A pass
trusts every claim ref, because only a writer can make one. A deleted
claim ref counts as released, whoever deleted it. A stored claim with no
release whose ref is missing, or points at another commit, is released
with reason `vanished`. Its PR doesn't land. The holder's next pass
reports the release and that its worker should stop, and the next claim
keeps the task's branch and open PR. Allow participating writers to
manage tracker issues and comments, create and delete tracker refs, push
task branches and manage PRs.

When a login leaves the spec issue's assignees, the next pass releases
every claim that login holds on the spec. Each released task's next claim
goes to an assignee of the spec issue when it has one, and the new holder
keeps the task's open PR and branch. The released session's next pass
reports that its claim was released by reassignment and that its worker
should stop. Use `avoozl handoff` to move one task between sessions.

## Adopt a task PR

A task PR is a PR into the task's destination base whose head branch is the
task's `branch` name for some login. Avoozl reads it from the destination,
or from a repository listed in `publishedHeads`. A PR from any other branch
isn't a task PR. When Bob opens #34 from `bob/union-fixtures` under
`"branch": "{login}/{task}"`, the next pass adopts it as the work of
`union-fixtures`.

- An unclaimed task is claimed for the PR author with no session. A task
  the PR author already holds keeps its claim and adopts the PR.
- A PR for a task claimed by another login isn't adopted. Its row shows
  `conflict` naming the PR and the holder.
- When two open PRs come from one task's branch, neither is adopted, and
  the row shows `conflict` listing both.
- An adopted PR needs the same checks, review and base verification as any
  task PR. Its start is its merge base with the destination base at
  adoption. With no session, the PR author owns its repairs and base
  updates.

A task PR body says `Part of` the spec issue, for example
`Part of example/widget-plans#12`. It never says `Closes`, so merging the
PR leaves the spec issue open.

## Show work on GitHub Projects

`projects` in the tracker policy names a shared
[GitHub Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects)
board. Each writing pass then keeps the spec issues on it current, and
gives each root epic a board of its own with one row for each task.

```json
{
  "projects": {
    "board": "https://github.com/users/alice/projects/4",
    "epics": {
      "union-mapping": "https://github.com/users/alice/projects/7"
    },
    "epicBoards": true
  }
}
```

`board` is the URL of one user or organization project. `epics` maps a
root epic's name to its own board, and `epicBoards`, which defaults to
`true`, lets a pass create a board for each root epic `epics` doesn't
name. A policy with any other key, a URL that doesn't name a project or
an `epics` key that isn't a root epic fails to load. Two trackers can
name the same `board`. Without `projects`, no pass, `status` or `setup`
makes a Projects call.

A board's visibility follows the tracker repository, the one that holds
the specs and spec issues, and no setting changes that. A public tracker
gets public boards, and a private tracker gets private ones, shared and
per-epic. When a board in the policy, or one recorded for an epic, is
public while the tracker is private, the pass writes nothing to it and
`status` shows one row that names the board for a person to fix, since
the board would show private specs.

### What each board holds

The shared board holds the spec issue of each spec a writing pass
drives. A spec that no pass drives after sync is turned on isn't added.
An epic's board holds the epic's spec issues, its included child specs'
issues among them, and one task row for each task of those specs. An
item on several boards gets the same values on each.

A task PR gets no item on any board. Its task row's `PR` field and body
name it instead. A writing pass archives each item already on a board,
the shared board included, whose PR a task names as its current or an
earlier PR. It does so once and then makes no more writes for that item. Avoozl adds no other issue, PR or draft and
deletes no item. It archives only those PR items and the row of a task
that an approved revision removes from the plan.

When a writing pass first drives a root epic with no board in `epics` and
none recorded, it looks for a board titled exactly after the epic and
owned by the shared board's owner. It uses that board when it finds one.
Otherwise it
[copies](https://docs.github.com/en/issues/planning-and-tracking-with-projects/creating-projects/copying-an-existing-project)
the shared board under that owner and title and sets the copy to the
tracker's visibility. The pass records the board's URL in the state
comment of the epic's spec issue in the same pass, so an epic gets at
most one created board. A copy keeps the shared board's fields, views and
workflow settings, so an epic's board needs no setup. With `epicBoards`
set to `false`, spec issues go on the shared board only, and an epic that
`epics` doesn't name gets no task rows. A read-only or paused pass
creates no board and writes no item.

### Task rows

A task row is a
[draft issue](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-items-in-your-project/adding-items-to-your-project#creating-draft-issues).
A draft lives only in its project, belongs to no repository and notifies
nobody, so a task row makes no repository issue and sends no
notification. A draft belongs to one project, so task rows go only on
the epic's own board, never on the shared board.

The row's title is the task's title without its refs and tags. Its body
links the task's spec issue and, once the task has a PR, that PR. A pass
assigns nobody to a row, writes no `@` mention in it and never converts
it to an issue.

For example, `union-fixtures` in the `union-mapping` epic moves through
these values.

| Task state | `Status` | `Waits on` | `PR` |
| --- | --- | --- | --- |
| Prerequisite not landed | `Todo` | `union-schema` | none |
| Ready, unclaimed | `Todo` | none | none |
| Claimed, worker running | `In progress` | none | none |
| Draft PR open | `In progress` | none | PR #34's URL |
| Checks, review or queue | `In review` | none | PR #34's URL |
| Conflict, stop or held | `Blocked` | none | PR #34's URL |
| Landing verified | `Done` | none | PR #34's URL |

A task waiting for a prerequisite stays `Todo`, and `Waits on` names
what it waits for. As each prerequisite lands, `Waits on` drops its ID,
so `Todo` with no `Waits on` reads as ready. A manual task stays `Todo`
until a person ticks it.

Each member of a [set of tasks in one PR](#land-related-tasks-in-one-pr)
shows the set's PR in `PR`. A member dropped from the set goes back to
its own `Status` and loses its `PR` value. A
[stacked task](#stack-a-task-on-its-prerequisites-pr) shows its own PR.

### Field values

Avoozl writes these fields. A
[single select](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-single-select-fields)
option matches a board's option by name, ignoring case, and the other
fields are
[text](https://docs.github.com/en/issues/planning-and-tracking-with-projects/understanding-fields/about-text-and-number-fields).

| Field | Type | Item | Value |
| --- | --- | --- | --- |
| `Status` | built-in single select | both | from the tables below |
| `Epic` | text | both | the item's root epic name |
| `Progress` | text | spec issue | verified landed tasks of all, such as `2/5` |
| `Task` | text | task row | the task's ID |
| `Group` | text | task row | the ID of the innermost group that lists the task |
| `Waits on` | text | task row | the IDs of prerequisites without a verified landing, in plan order, joined by `, ` |
| `PR` | text | task row | the URL of the task's current PR |

`Group` is empty for a task that no group lists, `Waits on` once every
prerequisite has landed, and `PR` while the task has no PR.

| Task row `Status` | When |
| --- | --- |
| `Todo` | row `ready`, `prerequisites`, `approval` or `manual` |
| `In progress` | row `claim`, `running`, `dispatch`, `dispatch-unknown`, `repair` or `stacked`, or the PR is a draft |
| `In review` | row `checks`, `base-update`, `queued`, `merge-queue`, `landing`, `review`, `human-review` or `human-merge` |
| `Blocked` | row `conflict`, `configuration`, `held`, `human-host`, `repair-failed`, `review-cap`, `policy` or `paused`, or the task is stopped |
| `Done` | the pass verified its landing |

When more than one value applies, `Done` wins, then `Blocked`, then
`In progress` for a draft PR. A row kind the table doesn't name gets no
`Status` write.

| Spec issue `Status` | When |
| --- | --- |
| `Todo` | no task claimed or landed yet |
| `In progress` | a task was claimed or landed |
| `Done` | the pass closed the issue as completed |

A pass writes a value only when it differs from the one it last wrote,
which it keeps in the spec issue's state comments. A value a person sets
by hand stays until the item's next change. When a board lacks `Task`,
the pass adds no task row to it and `status` shows a `projects` warning
naming the field, since a row without `Task` can't be found again after
a lost state. When a board lacks another field or a `Status` option, the
pass skips that value and `status` shows a `projects` warning naming it.
A Projects error never stops a claim, dispatch or landing: `status`
shows a `projects` warning and the pass retries that board no sooner
than an hour later.

### Who sees task rows

GitHub shows an item from a private repository only to people with
access to that repository. A draft belongs to no repository, so anyone
who can see a board sees its task rows. A row holds the task's title, ID
and links, all from the spec file. On a private tracker's private board,
each person you share the board with sees every task title on it, even
without access to the tracker repository. See
[Managing visibility of your projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-your-project/managing-visibility-of-your-projects).

### Turn off the built-in workflows

GitHub's
[built-in workflows](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations)
also write `Status`. `Pull request merged` would mark a task PR `Done`
before the pass verifies its landing, and `Auto-close issue` would close
a spec issue when its `Status` changes. Turn off each of these that is
on.

- `Item added to project`
- `Item reopened`
- `Item closed`
- `Pull request merged`
- `Pull request linked to issue`
- `Code changes requested`
- `Code review approved`
- `Auto-close issue`

Open the board, click the menu in the top right and click **Workflows**.
Open each workflow above and switch it off. Under "Statuses", click
**Sync with issue status** and switch it off too, so `Status` stays
separate from issue statuses. GitHub's API reads whether a workflow is
on but can't turn one off, so these clicks are a person's step.

### Set up a board

A person runs `projects setup` in a terminal before turning sync on.

```sh
avoozl projects setup --repo alice/widget-plans
```

Setup reports each board in the policy and each recorded epic board: its
owner, visibility, item count, missing fields and options, whether
`Status` syncs with issue statuses, and each built-in workflow above that
is on. It needs the `project` scope, and without it setup names the scope
and `gh auth refresh -s project` and makes no other call.

Setup offers to add each missing field and option, `Task`, `Group`,
`Waits on` and `PR` among them, and three
[views](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/changing-the-layout-of-a-view)
on the shared board and each recorded epic board. A view with the same
name counts as present.

| View | Layout | Shows |
| --- | --- | --- |
| `Specs` | table | spec issues |
| `Tasks` | board with `Status` columns | task rows, filtered by `has:Task` |
| `Plan` | table grouped by `Group` | task rows, filtered by `has:Task` |

The shared board holds no task rows, but it gets the task row fields and
views so that each epic board copied from it starts set up. The views
[filter](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/filtering-projects)
on `has:Task` because `is:draft` also matches draft PRs. A task in no
group shows under "No Group" in `Plan`.

Setup offers to set a board to the tracker's visibility when they
differ. With `--create OWNER`, it offers to create a shared board titled
after the tracker under that owner, sets its visibility, and prints the
policy line that names it. Setup never edits the policy.

Each create, add or visibility change names the owner, board and change
and asks in the terminal. `--yes` skips only that question. Without a
terminal, setup changes nothing and prints the command to run. For each
workflow that is on, and for issue status sync, setup prints the clicks
that turn it off and exits 1 until none is on. It also warns when a
public board would hold items from a private repository, and when a
board holds more than 45,000 of GitHub's 50,000 item limit. Leave setup
to a person: the epic skill tells agents not to run it.

See [Managing visibility of your projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-your-project/managing-visibility-of-your-projects)
and [Using the API to manage Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects)
for GitHub's side of these steps.

## Steer a task by comment

A repository writer steers one task with a command comment on the spec
issue or on any open task PR of the same spec. The first line holds
`/avoozl`, a command word and the task ID.

```text
/avoozl steer union-fixtures
Reuse the existing decoder instead of adding a second one.
```

```text
/avoozl stop union-fixtures
```

```text
/avoozl resume union-fixtures
```

- A comment is a command when its first line, with surrounding spaces
  removed, starts with `/avoozl` followed by a space or the end of the
  line. Avoozl ignores every other comment.
- The command words are `steer`, `stop` and `resume`. Every command names
  one task ID, even on that task's own PR. Write the ID as in the spec's
  checklist or as the qualified ID `avoozl validate` reports. A command on
  one task's PR can name another task of the same spec.
- A `steer` needs input on the lines after the first. Avoozl ignores the
  lines after `stop` and `resume`.
- Avoozl reads conversation comments only. Reviews, line comments and
  comments on merged or closed PRs aren't commands.

A command counts when its author has write access to the repository that
holds the thread: the tracker for the spec issue and the destination for a
task PR. The PR's author counts too, so the owner can steer a task PR that
opened under the owner's login. A comment by the policy's `runner` login,
by a bot, or one of Avoozl's own comments, doesn't count. A command by a login
without write access is ignored with no reply. Every assignment and repair
round tells the worker never to start a PR or issue comment with
`/avoozl`.

The Avoozl workflow answers each command once, as Avoozl's GitHub App,
and then evaluates the gate. A good command gets a receipt whose last line
is `<!-- avoozl:accepted ID WORD TASK -->`:

```markdown
Avoozl accepted this command for `union-fixtures`.

> /avoozl steer union-fixtures

https://github.com/example/widget-plans/issues/12#issuecomment-2001
<!-- avoozl:accepted 2001 steer union-fixtures -->
```

The workflow refuses a counted command with an unknown word, a missing or
extra word, a `steer` with no input or a task ID that names no worker task
of the spec. It also refuses a `steer` or `stop` for a task whose state
records a landing. The refusal quotes the line, says why and links the
command, and nothing else happens.

```markdown
Avoozl refused this command. `union-fixturs` is not a worker task of `union-mapping`.

> /avoozl stop union-fixturs

https://github.com/example/widget-plans/issues/12#issuecomment-2002
```

A pass reads only the App's receipts, so it acts on each command once. The
state comments record the highest comment ID handled in each thread.
Editing a handled command changes nothing, and a command deleted before a
pass reads its receipt is never acted on.

The next pass sends a `steer` to the task's current attempt as a `repair`
round, without waiting for a new head. Its source has kind `comment`, the
author's login, the task PR head or branch head and the comment's URL.
Failed checks and requested changes found in the same pass join that round.
A `steer` for an unclaimed task goes with its first assignment. The worker
reads the input on GitHub, then pushes a change for it or replies on the
comment's thread saying why it made none. A round that holds only
`comment` sources doesn't count toward `repair-failed`.

A `steer` holds landing of the task PR for one round. While the round is
open, the task's row is `repair` and names the PR, even when its checks and
reviews pass. The round closes when the PR head changes after the round
was sent, or when `lookup` reports that the worker's run ended its turn or
is gone. The PR then lands under the destination's usual rules on its
current head, and the same commands don't hold it again.

A `stop` pauses only its task. The spec's other tasks keep claiming and
landing. A stopped task gets no claim, dispatch, repair, branch update or
landing, and its row is `paused` with a link to the `stop` comment. A
running worker gets one stop request: a `stop` operation for an
[external runner](external-runner.md), or a line on the task's row for a
laptop session. The worker stops working and keeps its branch and PR.
The task keeps its claim, branch, PR and recorded attempt, and a `steer`
handled while it's stopped waits for the resume.

A `resume` undoes the stop. The next pass restarts a task that had a
running attempt with a new attempt on the same branch and claim, carrying
any waiting `steer`. A `stop` on a stopped task and a `resume` on a
running task change nothing. The paused label on the spec issue still
pauses every task, and a task resumed by command stays paused while the
label is on. When a writer adds the label, the gate fails on the open task
PRs of the spec and its child specs, and removing it evaluates them again.
The workflow removes a label added by someone without write access and
replies once.

## Hold a task that gains a prerequisite

A pass assigns a task only once every prerequisite has a verified landing,
unless the task [stacks](#stack-a-task-on-its-prerequisites-pr). A
merged spec
revision can later give a claimed task a new prerequisite, for example by
adding an inclusion above it, or reopen the landing of one it already had.
Avoozl then holds the task: it stops the worker, keeps its work on the
task branch and holds its PR until the new prerequisites land.

```markdown
- [ ] `union-build` Build and test the mapping
  - [ ] `union-cache` Include the [cache design](union-cache.md)
  - [ ] `union-fixtures` Generate fixtures
    - Each fixture decodes with the cached mapping.
```

When Alice merges the revision that adds `union-cache` while
`union-fixtures` is claimed and its PR #34 is open, `union-fixtures` is
held, and the child spec's tasks are its waiting tasks.

- A task is held when it has a current claim with an attempt, no verified
  landing, and a prerequisite in the approved plan with no verified
  landing. Every pass derives this from the plan and the stored landings,
  so the gate's pass on the push that merges the revision already sees
  it. A stacked task isn't held for a prerequisite whose open PR is
  below its PR in its stack. It is held only as
  [Hold a stacked task](#hold-a-stacked-task) describes, or for another
  prerequisite with no verified landing. A writing pass records the
  waiting task IDs and the hold's start time in the task's state comment.
- A writing pass that controls the attempt sends a running worker one stop
  request per hold: a `stop` operation with `reason` set to
  `prerequisite` for an [external runner](external-runner.md), or a line
  on the task's row for a laptop session. The request tells the worker to
  commit its work, push it to the assigned branch by name with no force
  push, then stop and keep its branch and PR. A worker that can't push
  says why in its reply's `detail`, which the row shows. An adopted PR
  with no session gets no request, and its row names the PR author.
- The task's row is `prerequisites`. It names the waiting tasks and
  carries the open PR's head and URL. The gate posts `pending` on that
  head with a reason naming the waiting tasks and the tag
  `[pass: prerequisites]`. A writing pass turns the PR's auto-merge off
  but leaves the PR ready and open.
- A held task gets no dispatch, repair, branch update, lens review or
  landing. A `steer` handled during the hold waits for the new attempt.
  A task PR that merges while its task is held doesn't count as a landing,
  and its row is `conflict`.
- The claim stays current during the hold, so the stopping worker's check
  before it pushes still finds its generation. Other tasks, including
  those above the inclusion and beside it in a `(**PARALLEL**)` group,
  keep running and landing.

A hold ends once every waiting task has a verified landing, or a stacked
task's prerequisite has an open PR it can stack on, and the held attempt
no longer
works: `lookup` reports that its run ended its turn or is gone, or the
laptop session that owns it dropped the attempt. Until then the row stays
`prerequisites` and says it waits for the worker to stop. The next writing
pass then releases the claim with reason `held` and claims the next
generation. A `held` release counts from any writer.

The new assignment keeps the task's branch, its open PR and the old
`start`, sets `existingHead` to the branch head and lists the verified
commits of every prerequisite. The branch first receives the base by a
[merge update](#update-a-pr-behind-its-base), with no rebase or force
push, so every commit pushed under the old generation stays in the PR.
A stacked task's branch is rebased instead, as
[Hold a stacked task](#hold-a-stacked-task) describes. A run that missed
the stop finds the changed claim before it pushes.

A task held and also stopped by command stays paused after its waiting
tasks land, until a `resume`. A `resume` during a hold leaves the task
held.

## Revise a task with pushed work

A merged revision can change a claimed task's own text after its worker
pushed a commit past the claim's `start`, on the task branch or in an open
PR. Its destination is unchanged. Avoozl keeps that work and the PR, and
has the worker revise them for the new text.

- A writing pass that controls the attempt sends a running worker one stop
  request: a `stop` operation with `reason` set to `revised` for an
  [external runner](external-runner.md), or a line on the task's row for a
  laptop session. The request tells the worker to commit its work, push it
  to the assigned branch by name with no force push, then stop. The pass
  records when it sent the request in the task's state comment.
- The claim stays current until the attempt no longer works: `lookup`
  reports that its run ended its turn or is gone, or the laptop session
  that owns it passes again. Until then the task's row is `claim`, carries
  the open PR's head and URL, and says the task text changed. The task
  gets no dispatch, repair, branch update, lens review or landing.
- The next writing pass then releases the claim with reason `revised`
  and claims the next generation for the new text. The new claim keeps the
  task's branch, its open PR and the old `start`, and the new assignment
  sets `existingHead` to the branch head. Outside a
  [stack rebase](#rebase-the-stack), which keeps each commit's change, a
  pass or worker never force pushes or rebases the branch, so every
  commit pushed under the old claim stays in the PR. Lens reviews run
  again for the new text: the task's state records when the `revised`
  release was recorded, and a lens status posted before then counts as
  missing, even on an unchanged head and under any later claim. The PR
  doesn't land, and the lens's findings aren't sent, until a fresh
  verdict arrives.
- An adopted PR with no session gets no request. Its claim gives way at
  once, and the PR is adopted again for its author.

A released claim whose branch has work otherwise gets a new branch named
for its generation. A `revised` release keeps the original branch, because
its work was built for the same task. A changed destination puts the work
in another repository or base, so that claim waits for a person on the
`approval` row instead.

## Clean up a removed task

A merged revision can drop a task that still has a claim or stored state.
Avoozl has no rename, so a renamed task is a removed task plus a new one
that starts unclaimed at generation 1.

```sh
avoozl handoff union-mapping --json
avoozl handoff union-mapping --prune --session "$SESSION_ID"
avoozl handoff union-mapping --prune union-cache --session "$SESSION_ID"
```

Alice renames `union-fixtures` to `union-samples` and removes `union-cache`.
`union-fixtures` has no commits on its branch, and `union-cache` has PR #34
open. The first command lists both. The second releases `union-fixtures`
and keeps `union-cache`. The third releases `union-cache` and leaves PR #34
and its branch as they are.

- A task is removed when a spec still in the epic has a stored state or an
  unreleased claim for its ID and the approved plan has no task with that
  ID. A removed task with a verified landing stays as stored and is never
  listed or touched.
- A removed task has work when its branch has a commit past the attempt's
  `start` or an open PR has that branch as its head. `handoff --json`
  lists each removed task with its spec, claim generation and holder,
  branch, PR URL and whether it has work.
- A writing pass on a running epic releases the claim of a removed task
  with no work, with reason `removed`, which deletes its claim ref, and
  drops its stored state. A `removed` release counts from any writer. A running
  remote run gets one `stop` with `reason` set to `removed`, and a laptop
  session gets an action telling it to stop its worker. The pass lists the
  release in `actions`. `handoff --prune` does the same on a paused or
  running epic, needs the access `--refresh` needs, and leaves the pause
  as it was.
- A removed task with work keeps its claim, branch and PR, because only a
  person can tell whether its commits start the replacement or are work
  the revision meant to drop. A writing pass that controls the attempt
  sends one `stop` with `reason` set to `removed` and turns the PR's
  auto-merge off once, leaving the PR ready and open. The pass reports one
  `conflict` entry in `waits` with a notice naming the task, its branch
  and its PR. Avoozl never closes the PR, deletes the branch or force
  pushes for a removed task.

The person decides what happens to the work. They can adopt it by hand
under the new task, close the PR, or run `handoff --prune TASK`. That
command releases each named removed task, with or without work, drops its
stored state and leaves the branch, its commits and the PR as they are.
It refuses a task the plan still has or one that isn't removed, and it
refuses the runner identity, so only a person's session releases work.
Afterward the gate treats the PR as one no task holds, and a pass doesn't
report it again.

## Verify a landing

The worker opens a PR from the assigned branch to the assigned base. Before
releasing dependent work, Avoozl SHALL verify that the candidate descends
from the claim start, includes the relevant base, and earned the configured
checks and approvals on that head by merge time. Each required check or
status context must report `success`. A counted reviewer must have write
access to the destination, be someone other than the PR author and meet
the configured reviewer rules. The merge commit must be present on the
destination. `rows[].artifact` records the PR URL, head, base, merge
commit, check results and review evidence for that worker task.

On an `auto` destination, and for a merge that isn't a person's, the
landed commit's own checks can stand in for the head's. A squash or
rebase landing whose head missed the latest base verifies once the landed
commit passes every required check. So does a landing of any method whose
head held its base but merged before its required checks passed. Avoozl
names the check, the head and the landed commit while it waits, and the
row shows `checks` while those checks run. A merge destination still
verifies only a head that holds its base. A lens that passed on the head
counts for a squash commit that holds the same change, by the patch match
a lens carry uses; the evidence names the head the lens ran on. A failed
check or a missing approval is never made up this way. Each other unverified landing shows a
`conflict` row that says which condition failed. A rebase landing holds
its base when the landed commit's tree equals the head's.

With `landing` set to `human`, a person merges the PR in GitHub, and that
merge accepts it. Avoozl never merges on such a destination, so a merge
by a user other than the policy's `runner`, of a head that extends the
claim start and landed on the base, lands the task even when a required
check or approval was missing at merge time. The receipt keeps the checks
and reviews the PR did get, names the merger in `acceptedBy` and lists
what was missing in `unmet`, as check names or `reviews`, `changes` and
`base`. The row reads, for example, "Accepted owner's merge without
`required-ci`, `reviews`." A bot's merge is held to the full rules. A
merge queue's merge counts as the merge of the person who added the PR,
as [Verify a queue landing](#verify-a-queue-landing) describes. With
`auto`, the owning laptop session can pass `--land TASK` or `--land '*'`.
An external runner follows the destination policy. Avoozl rechecks the head
and claim generation and requests an immediate GitHub PR merge pinned to
the head SHA. The destination must enforce up-to-date required checks for
automatic landing. Configure classic strict checks enforced for admins, or
a strict required-check ruleset without bypass actors, or a merge queue as
[Land through a merge queue](#land-through-a-merge-queue) describes. A
later pass verifies the landed commit. When the base moves, a pass brings
the PR up to date as described in
[Update a PR behind its base](#update-a-pr-behind-its-base).

When the base's strict rules require `avoozl/gate` from the App that the
repository variable `AVOOZL_APP_ID` names, the gate holds every landing
condition, described in [Gate status](gate.md). There Avoozl doesn't merge
task or progress PRs itself. Once a PR holds its base and waits only on
running checks, or is ready to land, Avoozl turns on GitHub auto-merge
pinned to that head, and GitHub merges it once the gate is green. GitHub
refuses auto-merge on a PR it can merge at once, and that head gets the
pinned merge instead. With `landing: human`, a person merges. Other bases
get the pinned merge from the next pass. Avoozl turns auto-merge off when
it stops landing the PR, for example after a failed check, a change
request, a `steer` or the paused label.

`progress` defaults to `worker`. When the spec lives in the destination,
its worker includes the task tick in the task PR. Set `progress` to `pull`
when progress belongs in the tracker. Workers then leave the boxes alone.
As task PRs land, Avoozl verifies them and ticks the tracking issue.
After every task and final integration has landed and any required
publication has been authorized, Avoozl opens one tracker PR for any
remaining checkbox edits. It waits for that PR to land before closing the
epic's tracking issue. When a destination names the tracker repository and spec
branch, the progress PR follows its checks, reviews and landing policy.
It needs only those checks, since lenses run only on task PRs.
Avoozl updates a PR behind its base after every task PR in line and, with
`auto` and `--land '*'`, lands it as a task PR once its checks pass.
Otherwise a person merges it. Avoozl closes a conflicting progress PR and
rebuilds it on the current tip. Dependent tasks can start as soon as
their prerequisites have verified landings.

A person reopens a landed task by unticking its box in the spec file on
the branch Avoozl reads boxes from. Avoozl finds the newest first-parent
commit there that changed the box from `[x]` to `[ ]`. When that commit is
later than the task's verified landing, the box was ticked at or after the
landing and then unticked on purpose. The next writing pass drops the
landing record, releases the spent claim, reopens the task issue and makes
the task ready for a fresh claim. A claim whose PR merged before the
untick is spent even when no release reached GitHub, such as a lease from
before claim refs, so the next claim takes a new generation. A claim
with no merged PR stays live and is never taken. An open box with no
untick after the landing means the tick is still to come, as with
`progress` set to `pull`, so the task stays done. Each untick reopens the
task once. Its redo lands after that commit and is done again. Its box is
ticked as usual.

An approved revision that changes a landed task's own text reopens it the
same way, whatever its box shows, so the revision PR may keep the box
ticked. Avoozl compares the text the landed claim recorded with the
approved text. When they differ, the next writing pass drops the landing
record, releases the claim and makes the task ready for a fresh claim of
the new text. The fresh claim records the new text, so later passes reopen
nothing. A revision that only ticks a box, reformats the text or edits other
tasks leaves the landing done. A landing whose claim recorded no text, such
as one recovered with no stored claim, stays done.

The progress change also keeps each spec in its
[folder](task-format.md#files). When it ticks a spec's last box, it moves
the spec from `todo/<category>/` to `done/<category>/` in the same commit
or PR. A spec in `done/` that gains an open box moves back to `todo/`. A
spec that `avoozl validate` reports as `spec.misplaced` on the base moves
to its expected path with the next box Avoozl ticks. A move keeps every
file's bytes and opens no extra PR. With `progress` set to `worker`, the
worker moves the spec with `git mv` in the claim PR that ticks the box.
`avoozl validate` reports `spec.category-missing` for a spec with no
`category`, and Avoozl doesn't move it. `avoozl status --list` skips the
specs in `done/`, except prerequisites of open specs and epics whose
tracking issues still need to close after their final progress PR lands.

For a manual task, a person records completion by ticking its checkbox in
a PR. Avoozl accepts an eligible human who merges the PR or approves its
head before merge. The `approvers` list limits sign-off to those GitHub
users. With no list, a human merger or a human reviewer with tracker
write access can sign. The configured runner login cannot sign. A worker
may write the design and still need a person to review its ordinary task PR.

An authoring task's PR writes a linked spec, and merging it approves that
spec. Avoozl lands the PR only after a person signs off, even with
`reviews: 0` and `landing: "auto"`. A `User` account other than the runner
and the PR author approves the PR head, or a `User` other than the runner
merges the PR. While the PR waits, its row has phase `human-review`, names
the spec and PR and lists the PR's requested reviewers as owners. A PR
merged without a sign-off shows `conflict`, and the linked spec's tasks
keep waiting. Choose who reviews with GitHub's code owners.

```text
# .github/CODEOWNERS
/specs/ @example/plan-owners
```

Turn on **Require review from Code Owners** for the tracker's
`specsBranch`. GitHub then requests `@example/plan-owners` on every
authoring PR.

For a coordinated release, use `repositories.<key>.base` as each SDK's
integration branch and `integrations.<key>.base` as its final branch. Once
implementation lands, `advance` freezes the participating integration
heads and opens a final PR for each destination. Avoozl verifies each
merge against those commits. A merged final PR verifies as a task PR does,
from the claim start of the integration's first task: a person's merge on
`landing: "human"` counts as that person's acceptance, even with a head
behind its base, and its receipt names the merger and what was unmet. A
final PR whose merged head isn't the frozen head, or whose head misses a
task's merge commit, shows `conflict`. Avoozl merges a final PR with the
integration's `method`, which defaults to its destination's, so
`integrations.<key>.method: "merge"` lands a final PR with a merge commit
over a `squash` destination. In a laptop session, `--land '*'` without
`--only` also authorizes eligible automatic final merges. `--land TASK`
applies only to that task's PR. Set `publicationTask` to the ID of a final manual
leaf so sign-off must follow all verified integrations. The release
owner then publishes the SDK.

## Update a PR behind its base

When a task PR's head doesn't contain the destination base, a pass updates
the branch or sends the worker a conflict round. For example, PR #34 on
`avoozl/union-mapping/union-fixtures` falls behind `main`.

```text
task PR behind main
  -> merges cleanly:  GitHub merges main into the branch, checks run again
  -> conflicts:       the worker resolves, explains each file, checks run again
  -> not clear-cut:   the worker reports blocked, the owner gets a conflict row
```

When the base merges cleanly, a pass asks GitHub's update-branch API to
merge `main` into the PR branch, with the head it read as the expected
head. It waits while a required check on that head is pending, and it
requests one update for each pair of PR head and base head. No pass
rebases or force pushes a task branch outside a stack. A PR in a stack
gets no update, and moves only by a [stack rebase](#rebase-the-stack).
The row shows `base-update` until the new head appears. The new head needs
the destination's checks, reviews and lenses again before it lands. A lens approval carries to the new head
when the update only merged the base cleanly, as
[Review with lenses](#review-with-lenses) describes. A squash landing
leaves the update's merge commit off `main`. An adopted PR with no session gets no update, and
its row names the PR author.

A pass updates one behind PR for each base at a time. The others show
`queued`, naming the PR ahead, until that PR lands or drops out. The PR
that gets the update is the one that ranks first, by the same rank a
[capped merge queue](#cap-the-entries-in-a-queue) lets PRs in by:

1. A PR that passed a required check failing on the base head and holds
   the base head or changes a file under `.github/workflows/`
   (`base-red`).
2. A PR whose task title ends with `(**CI-SPEED**)`.
3. The PR more unlanded tasks wait on. A set's PR counts the tasks that
   wait on any of its tasks.
4. The PR that joined the line first. On a base with no merge queue, a
   writing pass records when a PR's attempt first had a `base-update` or
   `queued` row, and the attempt keeps that time across new heads. A PR
   with no recorded time ranks as the time of the pass, the same for
   every epic the gate reads in one run.
5. The lowest PR number.

```text
main moves; #41 (epic codec) and #38 (epic parser) are green and behind
  #38 has 4 tasks waiting on it, #41 has 1
  -> #38 gets the update: "Waiting for the branch updater on #38."
  -> #41 is queued:       "Waiting for #38 to land or drop out."
```

A PR passed over this way waits at most until the PRs ranked ahead of it
land or drop out, and then gets the update.

A PR holds its base while its update is under way and while it waits only
on checks or its merge, so CI reruns only on the PR that lands next. An
up-to-date PR whose CI is still running holds the line. Once its CI
passed, it holds the line only while auto-merge is on and its row is
`landing`, `merge-queue`, or `checks` waiting on the destination's CI
checks alone. A PR with auto-merge on that waits on a lens, a review, a
repair or a person holds nothing, since that wait can take hours. A behind
PR gets updates whether or not auto-merge is on. A base with a merge queue
gets none of these updates, as
[Land through a merge queue](#land-through-a-merge-queue) describes.

With [`workflowBranchUpdates`](gate.md#update-behind-branches), the
gate's workflow makes the update and ranks the behind PRs of every epic on
the base as one line, so the order of the epics' names never matters.
Each pass keeps every behind PR's row as
`base-update: Waiting for the branch updater on <url>.`, in its report
and in `avoozl status --json`. Only the gate's status names the holder:
on each behind PR it passes over, `avoozl/gate` says
`queued: Waiting for #<holder> to land or drop out.`, naming the PR that
holds the line or the one it updates. That text changes only when the
holder does, so a line that stands still gets no new status.

A person's merge accepts a head that misses the base, so a pass leaves some
behind PRs as they are. On a `landing: human` destination with
`method: squash` or `rebase`, a pass doesn't update a task PR that merges
cleanly, passes its required checks and lenses, has its reviews and
sign-off, and has no change request, unresolved conflict round or closing
keyword. Its row shows `human-merge`, naming its head and the base head it
misses, and the gate posts `success` on that head. While GitHub still
computes whether the PR merges cleanly, the row shows `base-update` and the
pass makes no update until GitHub answers. The PR holds no line and isn't
offered to the branch updater, so the next behind PR gets the update. The
person's merge verifies with `base` listed as unmet. A pass still updates
the PR when classic protection or an active ruleset on the base requires
strict status checks, whoever may bypass them, or when it can't read
either. A `method: merge` destination, the progress PR and spec PRs always
get updates.

When GitHub reports that `main` doesn't merge cleanly, a pass sends the
task's worker one `repair` with a `conflict` source. The source names the
PR head, the base head and each path both sides changed. GitHub doesn't
name the conflicting files, so the list can include paths that merge
cleanly. The row shows `repair` with the round's brief, and a pass sends at
most one round for each pair of heads. When the host reports the task's
run as `not-started`, the pass dispatches the round as a new assignment on
the same branch.

The worker merges `main` into the existing branch, resolves each conflict
that is clear-cut, runs the destination's checks and pushes without force.
A resolution is clear-cut when it keeps the intent of both sides.

- Both sides added a section to `docs/guide.md` in the same place, and the
  worker keeps both.
- One side moved or renamed code the other side changed, and the worker
  reapplies the change in its new place.
- The other side already made the change in another way, and the worker
  drops the duplicate.

The worker then posts one PR comment that names each resolved path and
says how it resolved it, including any base line it dropped and why. When
any path needs a choice between outcomes the two sides want, such as two
different values for the same default, the worker pushes nothing and
reports blocked with those paths.

A head from a conflict round passes the same checks, reviews and lenses as
any task PR head. Before landing it, a pass also verifies that the head
contains the base head the round named, and that the worker's login posted
a PR comment after the push. The pass stores only paths, SHAs and counts.
The resolution text stays on the PR.

A pass shows a `conflict` row and sends a notice in these cases.

- The worker reported blocked.
- The round's push still doesn't merge `main` cleanly.
- The head lacks the round's base head or the resolution comment.

The row names the PR, its head, the base head and the paths, and asks the
owner to choose a resolution or push a new head. No pass sends another
round for that PR until its head or the base head changes.

## Land through a merge queue

When the destination base requires GitHub's merge queue, no pass updates a
behind PR. GitHub tests each queued PR on top of the base and the PRs ahead
of it, and the gate checks each queued commit, so the commit GitHub tests
is the commit that lands.

```text
main requires a merge queue (squash, all green)
  PR #41 green on its head -> enters the queue -> queued commit G1 = main + #41
  PR #42 green on its head -> enters the queue -> queued commit G2 = G1 + #42
  CI and avoozl/gate pass on G1 and G2 -> GitHub moves main to G2
  -> #41 and #42 verify from their merge commits, in one round
```

### When a base is a queue base

A base is a queue base when the rules a pass already reads from `GET
repos/{repo}/rules/branches/{base}` include a `merge_queue` rule. No
setting turns this on, and it costs no extra read. Avoozl lands through
the queue only when the rule's `grouping_strategy` is `ALLGREEN` and its
`merge_method` matches the destination's `method`. Otherwise the task's
row is `policy`, naming the rule and the setting that differs, and the
pass doesn't update, merge or queue the PR.
[Use a merge queue](gate-setup.md#use-a-merge-queue) lists the rules to
set.

GitHub offers merge queues only in public repositories owned by an
organization and in private ones under GitHub Enterprise Cloud. A
repository owned by a user, such as `mtdowling/avoozl`, has no queue base,
and GitHub refuses a `merge_queue` rule there with HTTP 422. Its PRs land
as [Update a PR behind its base](#update-a-pr-behind-its-base) describes.

On a queue base, no pass updates a task, progress or spec PR because it is
behind, and no PR into it shows `queued`. The gate's planned branch
updates name none of them either. A PR whose branch doesn't merge cleanly
with the base still gets a conflict round.

### Add a PR to the queue

A PR enters the queue only from a head whose required checks, lenses and
reviews pass, as for any landing. On an `auto` destination, a pass adds
it in one of two ways.

- When the base's rules require `avoozl/gate` from the App, the
  `merge_queue` rule meets the rules above, and the ruleset that holds it
  has no bypass actors, the pass turns on auto-merge pinned to the head,
  whether or not the head holds its base. GitHub adds the PR once its
  required checks, including `avoozl/gate`, pass on that head. Auto-merge
  needs the repository's **Allow auto-merge** setting. Without it, GitHub
  answers "Auto merge is not allowed for this repository", and the pass
  adds the PR the second way.
- Otherwise the pass adds the PR once its row is `landing`, with `PUT
  repos/{repo}/pulls/{number}/merge-async`, `merge_action` `merge_queue`
  and `sha` set to the head it checked. GitHub answers with a request ID,
  and the next pass reads the request's result. `enqueued` means the PR is
  in the queue, not that it landed. `failed` puts GitHub's message on the
  row, for example `Required status check "test" is failing.`

A pass makes at most one queue request for each head, and a PR with a
reason to jump enters as
[Jump a PR to the front of the queue](#jump-a-pr-to-the-front-of-the-queue)
describes. With `landing: human`, no pass adds a PR. A person's
**Merge when ready** adds it.

While a PR is in the queue, its row is `merge-queue`, naming its position
and the entry's state: `QUEUED`, `AWAITING_CHECKS`, `MERGEABLE`,
`UNMERGEABLE` or `LOCKED`. The gate treats that row as one that lands, so
`avoozl/gate` stays green on the head.

GitHub builds each entry on the branch
`gh-readonly-queue/{base}/pr-{number}-{sha}`, which holds the latest base,
the PRs ahead of it and this PR. The SHA in its name is the commit the
entry was built on, and the branch points at the queued commit. CI runs
there on `merge_group`. The gate posts `avoozl/gate` on each queued commit:
`success` when the entry's PR still lands on the head it entered with, and
`failure` when it doesn't. An entry GitHub hasn't built yet is `QUEUED`
with no queued commit, and it gets a status on a later gate run.

Lenses and reviews stay on the PR head. A lens reviews the PR's own diff,
and a queued commit holds other PRs' changes too, so no lens runs there.
The gate carries the head's lenses and reviews to the queued commit.

A stacked PR enters the queue with every PR below it, in order, and
GitHub removes every PR above one it removes.

### Jump a PR to the front of the queue

A pass can ask GitHub to put a PR at the front of its base's queue. GitHub
then rebuilds every group the PR moves ahead of, so a pass jumps only for
a reason it can show.

```text
main is red on test; queue holds #50 (building) and #51 (not built)
  PR #52 passes test on its head, which holds main's head
  -> the pass enqueues #52 with jump -> #52 is first, #50 rebuilds on it
  -> #52 gets one comment: base-red, test failed on main's head, 2 behind
```

A PR may jump when its row would be `landing` or `merge-queue`, its
destination's `queueJump` is `auto`, and one of these reasons holds.

| Reason | When | Why it pays |
| --- | --- | --- |
| `base-red` | A required check of the destination failed on the base head, and the PR's head passed it and either holds the base head or changes a file under `.github/workflows/` | Every group holds the failure, so its runs fail anyway |
| `unblocks` | At least `queueJumpUnblocks` tasks that haven't landed wait on the PR's task, directly or through other tasks | The waiting tasks outnumber the groups that rebuild |
| `ci-speed` | The PR's task title ends with [`(**CI-SPEED**)`](task-format.md#tasks-and-order) | Each rebuilt group runs with the faster CI |

A PR changing a workflow file covers a failure in CI itself, such as a
runner label or a missing tool. The waits behind `unblocks` come from the
plan's order, the same ones the ready rule reads. Only the tag gives
`ci-speed`. No pass judges a PR's effect on build time from its diff, its
files or past runs.

These limits keep jumps rare.

- A pass jumps only when at least one queue entry would end up behind the
  PR. For `unblocks`, the waiting tasks must also outnumber the entries
  ahead of the PR that GitHub has started to build, the ones with a
  `headCommit`. An entry GitHub hasn't built costs nothing to pass.
- A queue base has at most one jump in flight. From a jump's request until
  its PR merges or leaves the queue, no pass jumps another PR into that
  queue, so two jumps never rebuild each other's groups.
- When several PRs into one base could jump in a pass, the pass picks
  `base-red` first, then `ci-speed`, then `unblocks` with the most waiting
  tasks, then the lowest PR number.
- A pass jumps a PR only after its required checks, and `avoozl/gate`
  where the base requires it, pass on its head.
- A pass makes at most one jump per PR head, whether GitHub accepted it or
  not, and records it on the attempt.

A PR not in the queue jumps with the GraphQL `enqueuePullRequest`
mutation, `jump` set to `true` and `expectedHeadOid` set to the head the
pass checked. It takes the place of the add above, and a PR with a reason
to jump gets no auto-merge. GitHub refuses `jump` for a PR already in the
queue, so a queued PR behind position 1 gets `dequeuePullRequest` and then
that `enqueuePullRequest` in the same pass. When the enqueue fails after
the dequeue, the pass adds the PR back once with no `jump` and shows both
of GitHub's answers on the row. A jump's dequeue isn't a removal for
[Take a PR out of the queue](#take-a-pr-out-of-the-queue), and the
re-added entry gets the gate like any entry.

GitHub lets only a login with the **Jump to the front of the queue**
permission jump. The Admin role holds it, and a custom repository role can
add it. Before any jump, a pass reads the repository's `viewerPermission`,
at most once per repository per pass.

- When it reads null, as it does for a workflow's `GITHUB_TOKEN`, the pass
  doesn't jump. That token's jump would start no `merge_group` run and
  hold every entry behind it.
- A queued PR jumps only when `viewerPermission` reads `ADMIN` or GitHub
  accepted an earlier jump from that login in that repository, since a
  refusal after the dequeue costs the PR its place.
- A PR not in the queue may jump on any role, and GitHub's answer settles
  what the login may do.

When GitHub refuses a jump because the login lacks the permission, the
pass adds the PR as [Add a PR to the queue](#add-a-pr-to-the-queue)
describes and records the refusal for that login and repository. It shows
one notice, owned by the owner, that names the login, the repository, the
missing permission and `queueJump` `off`. No pass tries a jump in that
repository again until its login changes or `viewerPermission` reads
`ADMIN`, so the PR lands as if jumps were off.

Each jump GitHub accepts gets one PR comment from the bot. It names the
reason and its counts, and for each reason the entries the PR moved ahead
of and those GitHub had started to build.

| Reason | The comment also names |
| --- | --- |
| `base-red` | The failing check, the base head and the other landing-ready PRs into the base |
| `unblocks` | The waiting tasks |
| `ci-speed` | The tag |

The pass's `actions` hold the same reason and counts, and the row's next
step names the jump while the PR is in the queue.

Set jumps on each destination. `queueJump` is `auto` or `off` and defaults
to `auto`. With `off`, no pass jumps a PR into that destination or reads
its `viewerPermission`. Set `off` when people order the queue by hand.
`queueJumpUnblocks` is a positive integer and defaults to 3, so a task
with one or two waiting tasks doesn't jump for `unblocks`.

```json
{
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "test"
      ],
      "queueJump": "auto",
      "queueJumpUnblocks": 5
    }
  }
}
```

### Cap the entries in a queue

A queue's **Build concurrency**, the rule's `max_entries_to_build`, limits
how many entries GitHub builds at once, and the runners may manage fewer
at full speed. An entry past that waits unbuilt, yet its worker can't push
to it without leaving the queue, and each failure ahead rebuilds it. So a
pass lets a PR into a queue base only while the queue has room, and holds
the rest where their workers can still push.

```text
core-dev queue: cap 1, #60 building
  #61 and #62 are ready to land -> both rows are queue-full
  #61: "Waiting for room in the core-dev merge queue: 1 of 1 entries,
        cap measured from 4 builds, 1st in line."
  #60 merges -> the next pass or gate run lets #61 in; #62 is 1st in line
```

The count is every PR in the base's merge queue, whoever added it, plus
each PR into the base whose `merge-async` request is still `pending`, plus
each open PR into the base with auto-merge on and `avoozl/gate` `success`
on its head, since GitHub is about to add it. The open PR read already
holds all of this, so the count costs no read.

When a PR's row would be `landing` and the queue has no room for it, the
row is `queue-full`, owned by the driver. It names the count, the cap,
where the cap came from and the PR's place in line, and its text changes
only when one of those does. A held PR gets no `merge-async` request, no
`enqueuePullRequest`, no PR comment and no notice. Its project status is
`In review`.

- On a base that requires the gate, the pass still turns on auto-merge,
  except for a PR that may jump. The gate posts `pending` on a held PR's
  head, so GitHub doesn't add it. When room frees, the next gate run posts
  `success` and GitHub adds the PR with no pass in between. The gate ranks
  the held PRs of every epic it reads as one line.
- On a base with no gate, a pass adds a PR only from a `landing` row, so a
  `queue-full` row holds it.
- With `landing: human`, the row is `queue-full` in place of
  `human-merge`, owned by the owner, and the PR leaves the list of PRs
  ready for the owner to merge. On a base with no gate nothing stops a
  person's **Merge when ready**, and no pass tries to, so the hold is
  advice.

A held PR isn't in the queue, so its review, steering, repair and
conflict rounds need no dequeue, and it keeps its place in line across new
heads. The cap only gates entry. A PR in the queue stays when the count
rises above the cap, and the gate treats a queued commit whose PR is
`queue-full` on the head it entered with as landing, so the cap never
fails a queued commit or rebuilds the groups behind it. Claims,
assignments, dispatches and rounds go on while PRs wait.

Each pass ranks the held PRs into a base and lets in as many as the cap
minus the count, in this order.

1. A PR that meets the [jump](#jump-a-pr-to-the-front-of-the-queue)
   `base-red` test, even with `queueJump` `off`.
2. A PR whose task has the `(**CI-SPEED**)` tag.
3. The PR with more unlanded tasks waiting on its task, counting every
   waiting task, not only `queueJumpUnblocks` or more.
4. The PR whose attempt first had a row that would land earliest.
5. The lowest PR number.

A PR let in gets the row it would have had and enters as
[Add a PR to the queue](#add-a-pr-to-the-queue) says, or by a jump where
jumps allow one. While the base is red, every group fails anyway, so one
`base-red` PR enters a full queue as one entry over the cap. The attempt
records it, and no second PR enters over the cap until it leaves the
queue. A stack takes one place in line from its first PR and enters whole
or not at all. While it is first and doesn't fit, no PR behind it enters,
so the queue drains until it fits or is empty. A
[set](#land-a-set) takes one place in line, ranked by the tasks waiting on
any of its tasks.

Set the cap on each destination. `queueCap` is `auto`, `off` or a positive
integer, and defaults to `auto`. A number is the cap. `off` holds no PR.
`auto` measures the cap from slow queue builds.

- When a PR has waited in the queue for 30 minutes plus one sweep, a
  writing pass [diagnoses](#recover-a-stalled-epic) its queued commit. The
  first diagnosis with `minutes` records a sample on the epic's state:
  the entries with a queued commit in that queue read, the cap in force,
  and the runner wait and execution minutes of the slowest check. The
  state keeps the newest 10 samples per base. Sampling adds no read.
- A sample's capacity is its building entries times execution divided by
  execution plus runner wait. Two entries that waited as long as they ran
  give 1. When runner wait was under a tenth of the time, the runners kept
  up, and the capacity is one more than the larger of its building entries
  and the cap then in force, up to `max_entries_to_build`, so the cap
  climbs one step at a time.
- With at least 3 samples from the last 24 hours, the cap is the median
  of their capacities rounded up. It is no lower than the rule's
  `min_entries_to_merge` or 1 and no higher than its
  `max_entries_to_build`, and when the floor exceeds the ceiling, the
  ceiling wins.
- With fewer, the cap is the lowest cap another epic state in the same
  run measured from 3 or more samples, or `max_entries_to_build` when none
  did. The row's cap source says which.

A queue whose builds finish within 30 minutes plus a sweep gets no
samples, since its runners keep up, and its cap falls back as above. Each
sample measures the whole base, so epics that share a base reach about the
same cap, and a cap that fell recovers within a day once builds stop
waiting on runners. A person who wants a
held PR in now sets `queueCap` to `off` or a larger number.

```json
{
  "repositories": {
    "core": {
      "repository": "example/core",
      "base": "core-dev",
      "checks": [
        "test"
      ],
      "queueCap": 2
    }
  }
}
```

A base with no `merge_queue` rule has no cap, whatever `queueCap` says.
There, [base updates](#update-a-pr-behind-its-base) keep at most one PR
per base in its final CI run, and turning on auto-merge starts no run, so
holding a PR would only delay it.

### Take a PR out of the queue

GitHub refuses a push to a queued PR's branch with `GH006`, "Branches that
are queued for merging cannot be updated." So a writing pass that controls
the attempt removes a queued PR with the GraphQL `dequeuePullRequest`
mutation before it starts any round that pushes. It does so wherever it
would turn auto-merge off on another base: a stop, a paused spec, a
review-cap hold, a held prerequisite, a steering round, a repair round, a
conflict, or a policy or rules change. GitHub records the removal's reason
as `manual`. A PR still waiting to enter gets its auto-merge turned off
instead.

A pass makes no call for a PR that already left the queue, merged or
closed, and dequeues each head at most once. The new head the round
pushes needs its own lenses and reviews before it enters again.

When GitHub removes a PR itself, for example after a failed check or a
timeout, the next pass shows the reason from the PR's newest
`RemovedFromMergeQueueEvent` on the row. No pass adds that PR again for
the same head and base head.

### Verify a queue landing

GitHub merges a passing entry into the base, so the PR's merge commit is
the queued commit CI and the gate tested. When two PRs merge in one group,
each merge commit is that PR's own queued commit, the second on top of the
first, and each PR gets its own landing.

A PR the queue merged has a verified landing when all of these hold.

- Its merge commit is on the base.
- Its head at merge is the head the pass recorded when it added the PR.
- Every required check of the destination, and `avoozl/gate` where the
  base requires it, passed on the merge commit or on the queued commit it
  came from.

The head doesn't need to hold its base, for any `method`, since the queue
tested it on top of the base. The landing receipt names the merge commit
and the queued commit. On `landing: human`, the person who added the PR to
the queue, read from its newest `AddedToMergeQueueEvent`, counts as the
person who merged it.

### Land a final PR on a queue base

A final PR into a queue base lands through the queue as a task PR does.
Avoozl doesn't wait for its head to hold the base, doesn't update its branch
and doesn't merge it directly. Once the final PR's head is its frozen head
and its checks and reviews pass, the pass records that head as the landing
decision and adds the PR as a task PR's add does: it turns on auto-merge
pinned to that head where the base's rules require `avoozl/gate`, and
otherwise asks GitHub to add the PR with `merge-async`, pinned to that
head. The integration's row shows `merge-queue` while the
PR is queued, and where the base requires `avoozl/gate`, the gate passes
the final PR's queued commit while that row lands. With
`landing: "human"`, a person adds the PR with **Merge when ready**.

The queue's rule sets the merge method, so the integration's `method` must
match the rule's `merge_method`. A `REBASE` queue doesn't take a final PR
whose head holds a merge commit, such as a sync's, since GitHub doesn't
document how it rebases one. In both cases the integration's row shows
`policy`, naming the setting, and Avoozl adds nothing.

On a base with a queue cap, a final PR takes one place in the line of held
PRs. It ranks after `base-red` PRs and counts no waiting tasks, so PRs that
unblock tasks go first. While the queue is full, its row shows
`queue-full` and Avoozl sends no queue request for it; where auto-merge is
on, the gate holds its head as it holds a task PR's. A queue merge of the
recorded head verifies as above, and its receipt names the merge commit and
the queued commit.

## Stack a task on its prerequisite's PR

On a `squash` destination, a pass can claim a task whose prerequisite
still has an open PR. The task's PR targets that PR's branch, and a pass
links the two PRs as a GitHub stack.

```text
union-cache    PR #33 (base main)                                <- bottom
union-fixtures PR #34 (base avoozl/union-mapping/union-cache)
union-docs     PR #35 (base avoozl/union-mapping/union-fixtures) <- top
  -> #33 gets a fix:   #34 rebases onto #33, then #35 onto #34
  -> #33 and #34 pass: one stack merge lands #33 and #34, two squashes
  -> GitHub rebases #35 onto main, and #35 lands on its own later
```

GitHub runs the stack base's CI and rules on every PR in the stack,
rebases the rest of the stack when its bottom merges, and merges a run of
PRs from the bottom all or nothing. Avoozl decides which task may stack,
when a stack needs a rebase, whether each PR holds the PR below it, and
when a run of PRs lands.

### Turn on stacking

A destination stacks task PRs only when all of these hold.

- Its `method` is `squash` and its `landing` isn't `human`.
- GitHub answers `GET repos/{repo}/stacks` with 200. A pass makes that
  read at most once per destination per run, and only when a task there
  could stack. A 404 turns stacking off for that destination for the run.
- The base's branch rules, from the rules read Avoozl already makes,
  include `non_fast_forward`.
- `gh stack --version` succeeds on the machine running the pass.

`avoozl setup` notes once a `squash` destination whose base lacks
`non_fast_forward`, and once a machine without `gh stack`, with its
install step.

```sh
gh extension install github/gh-stack
```

Where stacking is off, a task waits for every prerequisite's verified
landing.

### When a task stacks

A task stacks when stacking is on for its destination and at least one
prerequisite lacks a verified landing. The open PRs of those
prerequisites must form one chain in the task's repository whose bottom
targets the destination base, and the chain's top PR must belong to one
of them. This covers every prerequisite in the approved plan, including
those an inclusion adds.

- The top PR is open, isn't a draft and has no review requesting changes.
  Pending or failed checks and lenses don't stop the start, because a
  rebase takes in each later fix.
- Neither the task nor a prerequisite in the chain is manual or an
  authoring task, and neither is paused, stopped or held.
- The top PR's `stack` field shows no PR above it, because a stack is one
  linear chain. When two ready tasks could stack on the same top, the
  usual claim order picks one and the other waits.
- The chain holds fewer than three PRs. Each level adds a rebase whenever
  the bottom moves.

A task with two unlanded prerequisites in different chains waits for one
of them to land. A stacked claim counts toward `maxClaims` like any
claim. A read-only pass reaches the same answer as a writing pass.

### Open the stacked PR

A writing pass claims the task under the usual claim rules, with the top
PR's head as `start`, and creates the task branch at that head. The
assignment's `stack` field names the top PR's task ID, branch, head and
PR URL, and `prerequisites` lists the verified landings of the other
prerequisites. The worker opens its PR with the top PR's branch as its
base, so the PR shows only the task's own commits.

A writing pass links the new PR above the top PR, once per PR. It calls
`POST repos/{repo}/stacks` with both PR numbers when the top PR is in no
stack, and `POST repos/{repo}/stacks/{number}/add` with the new PR's
number otherwise. It reads stack membership from the PR reads it already
makes. A pass binds the PR by its head branch and base, and reads its
checks, reviews and lenses on its head as for any task PR, against the
stack's base.

While a PR below it lacks a landing, the task's row is `stacked` and
names that PR. The gate treats a stacked PR as a task PR into the stack's
base. It posts `success` once the PR's own checks, reviews and lenses pass
and its head holds its base, since GitHub requires every PR below it to
pass too. A stacked head holds its base when it contains the head of the
PR below, and the bottom's head when it contains the destination base. A
base rule that requires up-to-date branches doesn't count as that check
on a stacked PR, so the gate checks it itself.

### Rebase the stack

GitHub refuses `update-branch` and auto-merge on every PR in a stack, the
bottom included, so a stack moves only by rebase. A pass gives no PR in a
stack a [base update](#update-a-pr-behind-its-base). A writing pass
rebases the stack when a PR in it doesn't hold its base, every required
check other than lenses passed on the head it must hold, and no task in
the stack has an open round. It rebases once per set of the stack's heads
and the destination base head.

1. The pass makes a private clone and fetches each stack branch at the
   head it read and the base at the base head it read. It fetches nothing
   after that.
2. When the bottom doesn't hold the base, the pass rebases the bottom's
   own commits onto that base head with `git rebase`.
3. It rebases each branch above onto the one below, running `gh stack`
   with the GitHub login its own calls use.

   ```sh
   gh stack init --base main avoozl/union-mapping/union-cache \
     avoozl/union-mapping/union-fixtures avoozl/union-mapping/union-docs
   gh stack rebase --no-trunk
   ```

4. It checks that each remote-tracking branch still names the head it
   read, and pushes nothing when one doesn't.
5. It pushes every rebased branch in one atomic push that names each one
   once, leased at the head it read, and names no other ref.

   ```sh
   git -c push.pushOption=pull.stacked push origin --atomic \
     --force-with-lease=refs/heads/avoozl/union-mapping/union-fixtures:"$FIXTURES_HEAD" \
     --force-with-lease=refs/heads/avoozl/union-mapping/union-docs:"$DOCS_HEAD" \
     refs/heads/avoozl/union-mapping/union-fixtures:refs/heads/avoozl/union-mapping/union-fixtures \
     refs/heads/avoozl/union-mapping/union-docs:refs/heads/avoozl/union-mapping/union-docs
   ```

A lease protects a branch only when it names the head the pass read.
`gh stack push` fetches each branch and leases at the tip that fetch
returns, and `gh stack rebase` without `--no-trunk` fetches and
fast-forwards the branches. Either one would take in a worker's push that
arrived after the read and then rewrite it away, so the pass uses
neither. With each branch leased at its read head, a branch that moved
after the read fails the whole push, nothing is rewritten, and the next
pass reads the new heads. The private clone keeps the rebase out of the
task worktrees, which share one Git directory and one `gh stack` catalog.
`gh stack` runs with the pass's own login because the token `gh` hands
its extensions can lack access to the stacks API, which then answers 404.

When either rebase stops on a conflict, the pass aborts it, pushes
nothing and sends the worker of the task whose branch stopped one
`repair` round with one `conflict` source. The source's `base` is the
head the branch must hold, and `paths` lists the files both sides
changed. The round follows the [conflict round](#update-a-pr-behind-its-base)
rules, except that the worker rebases only the task's own commits onto
`base` in place of the merge. It pushes its own branch alone, by name,
leased at the PR head the round names.

```sh
git push origin --atomic \
  --force-with-lease=avoozl/union-mapping/union-fixtures:"$PR_HEAD" \
  avoozl/union-mapping/union-fixtures
```

The next pass rebases the rest of the stack. The stack rebase push and
the conflict round push are the only force pushes Avoozl makes or asks
for.

After the bottom merges, GitHub rebases the PR above onto the stack's
base and retargets it. A pass doesn't rebase a stack while GitHub does,
and waits until the PR above has a new head with the stack's base as its
base. After each rebase, a writing pass records as each rebased attempt's
`start` the head its branch was rebased onto, read from GitHub and never
from the worker. Every check that a head descends from the claim start
uses it. A round sent to a task after its branch was rebased names the
PR's current head, and the worker starts from that head.

### Review a rebased head

A rebase gives each PR above a new head. Lens reviews run on each stacked
head against its diff with the branch below, with earlier verdicts
carried as [Review with lenses](#review-with-lenses) describes. A lens
`success` carries to a rebased head when the compare of the branch below
with each head lists the same paths, statuses and patches. The ancestry
and merge-only conditions of a carry across a base merge don't apply.

A person's approval doesn't carry. GitHub dismisses it on the rebased
push wherever the base dismisses stale approvals, and Avoozl counts an
approval only on the head it approved. So a rebased head needs the
destination's `reviews` again, even when its diff is unchanged. Until it
has them, its row is the row of any task PR that waits for reviews, and
the gate posts no `success` on it. When a push leaves a PR without an
approval it had on the head before, a writing pass requests review again
from each such reviewer, once per head, with
`POST repos/{repo}/pulls/{number}/requested_reviewers`.

Stop, resume, steer, pause and repair rounds act on a stacked task and
its own PR as on any task, and a command on a task below doesn't stop it.
A stacked task's review rounds count against its own `reviewRounds`, and
a conflict round from a stack rebase doesn't count as a review round. The
claim, its generation and its release follow the usual claim rules, and a
claim released while its task stacks leaves its PR open.

### Land the stack

A pass lands a stack only from a `landing` row. It sends the request
`gh stack merge` sends, with `sha` set to the head it tested.

```sh
gh api -X PUT repos/example/widget-sdk/pulls/34/merge-async \
  -f merge_method=squash -f merge_action=direct_merge -f sha="$HEAD"
```

- Where the base's rules require `avoozl/gate` from the App, the request
  names the highest PR whose row, and the row of every unlanded PR below
  it, is `landing`. Elsewhere it names only the bottom PR.
- On a [merge queue](#land-through-a-merge-queue) base, the request sets
  `merge_action` to `merge_queue` and no `merge_method`. It never sets
  `bypass_rules`.
- A pass sends one request per stack per set of heads. It stores the
  request's UUID and reads `GET .../merge-async/{uuid}` once on the next
  pass. A 409 stores the UUID it returns, and a 404 on the result reads
  the PRs' merge state instead. A `failed` result shows its message on
  the row of the PR the request named, and the next request waits for a
  new head in the chain. An `enqueued` result isn't a landing.

GitHub merges each PR in the run as its own squash commit, in order. Each
gets its own verified landing from its own squash commit, and
verification accepts as that commit's first parent the squash commit of
the PR below it in the same merge. No pass turns on auto-merge for a PR
in a stack, since GitHub refuses it. A task PR merged into a branch other
than the stack's base isn't a landing, and its row is `conflict`, naming
the PR.

### Hold a stacked task

A review requesting changes, a failed check or a failed lens on a PR in a
stack doesn't hold or stop the tasks above it, and the PRs below it still
land. A pass doesn't [hold](#hold-a-task-that-gains-a-prerequisite) a
stacked task for a prerequisite whose open PR is below the task's PR in
its stack. Once the fix is pushed below and passes its checks, the next
stack rebase brings it up.

A pass holds the tasks above a PR in a stack when that PR closes
unmerged, its claim is released, or its task is reopened or removed. The
hold keeps their branches and PRs, and a running worker gets one stop
request with `reason` set to `prerequisite`. A writing pass then unstacks
that stack once with `POST repos/{repo}/stacks/{number}/unstack`, and
links the open PRs below the closed one again.

The hold ends once the worker has stopped and the prerequisite has a
verified landing or an open PR the task can stack on. The new claim keeps
the branch and PR. A pass rebases the branch onto the prerequisite's new
top PR or the destination base, as [Rebase the stack](#rebase-the-stack)
describes, and changes the PR's base once with
`PATCH repos/{repo}/pulls/{number}`.

## Land related tasks in one PR

When a ready task is followed by more tasks in the same list, a pass
claims them together as a set, gives the set to one worker and lands it
as one PR. The first task is the lead, and the tasks after it are its
members. Each task keeps its own claim ref, row, checklist line and
landing receipt.

```text
### Phase 2: Parser
- [ ] `p-read`   Read the token table           <- lead, ready
- [ ] `p-report` Report unknown tokens          <- member
- [ ] `p-name`   Name the file in each report   <- member
- [ ] `p-out`    Write reports (**PARALLEL**)   <- a group ends the set
  -> three claim refs, one branch avoozl/parser/p-read, one worker
  -> PR #41 lists p-read, p-report and p-name
  -> one lens review per head, one CI run per head, one queue entry
  -> #41 lands once, and each task verifies from its merge commit
```

Serial tasks in one phase would otherwise land one after another, each
PR paying for its own CI run, lens reviews, base updates and queue entry.
A set lands the same tasks with one of each.

### Which tasks join a set

When a writing pass claims a ready leaf, it adds the leaves after it one
at a time, while the set holds fewer tasks than the lead's `tasksPerPull`
and the next leaf meets all of these:

- It is the next sibling of the set's last task in the same untagged
  list: the top-level items of one phase, or the children of one group
  without `(**PARALLEL**)`.
- It has no children and isn't an inclusion.
- It isn't manual, an authoring task or the `publicationTask`.
- It has no verified landing, no current claim and no stored attempt
  without a release.
- It isn't stopped by command, and under `--only` it is selected.
- Every prerequisite other than the set's last task has a verified
  landing.
- Its destination, resolved with its `tasks.<id>` overrides and leaving
  out `tasksPerPull`, and its prompt hooks equal the lead's.
- Its own `tasksPerPull` isn't 1.

The first leaf that fails ends the set, and no leaf after it joins. List
order alone decides, so a read-only pass gets the same answer from the
plan and the claim refs. A phase or a group marks where the spec's author
wants the work above to be whole first, so either one ends a set. The
children of a `(**PARALLEL**)` group aren't siblings in an untagged list,
so each lane can form a set of its own and runs beside the others. A lead
that [stacks](#stack-a-task-on-its-prerequisites-pr) can lead a set, and
its members meet the same rules.

Avoozl never judges which files tasks touch. To keep a task's PR to
itself, give it `tasks.<id>.tasksPerPull: 1`.

### Size a set

`tasksPerPull` on a destination caps the tasks in one set, the lead
included. It is an integer of at least 1 and defaults to 8, and
`tasks.<id>.tasksPerPull` overrides it for that task. The lead's value
caps its set. A task with 1 leads a set of only itself and joins none. A
policy with any other value, such as `0` or `2.5`, fails to load.
Changing `tasksPerPull` keeps an existing claim.

```json
{
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "test"
      ],
      "tasksPerPull": 4,
      "tasks": {
        "p-out": {
          "tasksPerPull": 1
        }
      }
    }
  }
}
```

### Claim a set

The pass claims the lead first, as
[Claim a task by ref](#claim-a-task-by-ref) describes, then each member in
list order, each with its own claim ref at its own next generation. Each
member's claim record names the lead's branch and start, the lead's task
ID as `lead` and the lead's claim generation as `leadGeneration`, and
holds the member's own task text digest.

```text
refs/avoozl/claims/parser/p-read/1    branch avoozl/parser/p-read
refs/avoozl/claims/parser/p-report/1  branch avoozl/parser/p-read, lead p-read, leadGeneration 1
refs/avoozl/claims/parser/p-name/2    branch avoozl/parser/p-read, lead p-read, leadGeneration 1
```

- GitHub creates one ref per call, so the claims aren't atomic. When a
  member's ref create finds another attempt's claim, the set ends before
  that member, and the members claimed before it stay.
- Each claimed task counts toward `maxClaims`. The set that reaches
  `maxClaims` still takes its members up to `tasksPerPull`, and the pass
  claims no other task after it.
- The set's members are the tasks whose live claim refs name the lead's
  task ID and its current claim generation. The lead's state records its
  members' IDs in list order, and each member's state records the lead's
  ID. A stop and resume gives the lead's claim a new attempt and keeps
  the members. No later pass adds a member, except to claim one again
  whose ref vanished.
- The set's branch is the lead's branch under the destination's `branch`
  template, so `avoozl review`, adoption and the gate find the PR by the
  lead's ID.
- Each member's state holds a passive attempt that names the member's own
  generation and claim commit with the lead's branch, start and attempt
  ID, and `lead`. A pass reads the member's row, PR, phase and landing
  from the lead's attempt. Nothing is dispatched, repaired, updated,
  reviewed, armed or merged from a member's attempt.
- A prerequisite inside the set isn't a wait. A member gets no
  `prerequisites` row and no [hold](#hold-a-task-that-gains-a-prerequisite)
  for the task above it, only for a prerequisite outside the set.

### Work on a set

The lead's assignment carries `members`: each member after the lead with
its task ID, title, acceptance lines and claim generation, in list order.
Every dispatch, repair and stop request goes to the lead's attempt, and a
member gets no request of its own. The `start` and repair hooks come from
the lead's [prompt hooks](#add-prompt-hooks).

- The worker makes one commit per task in list order, and each message
  names the task's ID. Where the worker records progress, that commit
  ticks the task's box, and the last tick moves the spec as it does for
  one task.
- Before each push, the worker checks the claim ref of every task in the
  set, and stops when one is missing or doesn't name the lead and its
  claim generation.
- The worker meets every acceptance line of every task in the set, and
  each requirement each task cites. It marks the PR ready only when every
  task the body lists is done.

### Write the set's PR body

The PR title is one short imperative sentence for the whole set. The body
says `Part of` the spec issue, never a closing keyword, and lists each
task of the set in list order as a heading line `` ### `ID` Title ``,
followed by that task's `Acceptance` checklist.

```markdown
Part of example/widget-plans#12

### `p-read` Read the token table

- [x] Each row defines one token kind

### `p-report` Report unknown tokens

- [x] Each unknown token has a line and column
```

A pass reads the listed tasks from the body in the open PR read it
already makes, so the list costs no call. A body with no such heading
lists every task of the set, so a draft PR opened before the first commit
needs no edit. When a writing pass first reads a changed list, it records
the time on the lead's state as `listed`.

### Review a set once

Each lens gets one [review entry](#review-with-lenses) per PR head for the
whole set. The entry's `task`, `title` and `acceptance` are the lead's,
and `members` lists each member's task ID, title and acceptance lines.
The `<text>` part of its `id` hashes the title and acceptance lines of
every task in the set, lead first, so it changes when a task's text or
the set's task list changes.

The reviewer rules on each acceptance line by task ID and number, such as
`` `p-report` 2. pass ``. Any `fail` or unruled line means `changes`. A
lens status posted before the lead's `listed` time counts as missing, even
on an unchanged head, so a set that drops a member gets a fresh review of
the shorter set. A lens [carries](#review-with-lenses) to a clean base
merge as for any task PR.

A failed lens or a person's requested changes sends the whole set back to
its worker in one repair round. A review never drops a task from the set:
a later member's commit builds on the one the reviewer rejected. The
rounds count on the lead's attempt against the lead's `reviewRounds`, one
per round however many tasks the findings name.

On a set's `review-cap` row, the driver can also post
`/avoozl steer MEMBER` with its reason on the next lines. The next pass
sends one round with a `members` source that drops that member and the
later ones, as [Drop a task from a set](#drop-a-task-from-a-set) says. The
row names that ruling, and the round counts as a review round.

### Drop a task from a set

A set gets shorter only from its end, because each member waits on the
one above it. A worker that can't finish a member reverts each commit it
made for that member and every later member with `git revert`, removes
their headings from the body and finishes the tasks before it. It never
force pushes. The dropped commits stay reachable from the PR's
`refs/pull/N/head`. A worker that can't finish the lead, or can't drop a
member this way, reports a blocker as for one task.

- When the body lists the lead and an unbroken run of the members after
  it and leaves out the rest, a writing pass releases the claim of each
  member it leaves out with reason `dropped` and removes it from the
  lead's state. A `dropped` release records no `branch` and no `start`,
  so the member's next claim takes its own branch from the base head,
  and the set's PR never counts as its landing.
- A body that leaves out the lead, skips a member and lists a later one,
  or has a heading naming a task of the spec outside the set gives the
  lead's row `conflict`, naming the PR and the headings. The PR doesn't
  land.
- A dropped member waits for the set to land, as its list order says, and
  can then lead a set of its own. It never stacks on the set's PR.
- When a member's claim ref is gone, or names another lead or generation,
  while the lead's claim holds, a writing pass claims the member's next
  generation for the set when it still meets the member rules apart from
  the claim. Otherwise the pass sends one `members` round for that member
  and the later ones, which doesn't count as a review round.

### Revise a set

- A revision that gives a member a prerequisite with no verified landing
  outside the set gets one repair round with one `members` source, naming
  that member and every later member to drop. The round selects the
  lead's `repair.steer` hook and doesn't count as a review round. Until
  the drop, a writing pass turns the PR's auto-merge off, and the gate
  posts `pending` as for a
  [held task](#hold-a-task-that-gains-a-prerequisite). A merge after the
  revision's approval gives that member and the later ones `conflict`,
  while the tasks above them land.
- A revision that gives the lead such a prerequisite holds the whole set
  as one task. The claims after the hold keep the set's members.
- A revision that changes the own text of a task in the set after the set
  pushed work [revises](#revise-a-task-with-pushed-work) the whole set,
  and the new claims keep the members.
- A revision that removes a member releases it with reason `removed`.
  When the branch has a commit that names the member, the pass first
  sends one `members` round that reverts that member's commits and the
  later members'. The set's other tasks keep the PR, and the
  [removed-task](#clean-up-a-removed-task) cleanup doesn't apply to it
  while any task of the set holds a claim.
- A [command](#steer-a-task-by-comment) naming any task of the set acts on
  the whole set. `--only` or `--land` naming any task of a claimed set
  selects, or authorizes the landing of, the whole set.

### Land a set

The lead's row is the set's row, and each member's row shows the lead's
phase and the set's PR. The lead's row is `landing` only when the claim
ref of every task in the set holds, the body lists exactly the set, no
task in it is paused, stopped, held or removed, and the usual landing
conditions hold. The gate binds the set's PR to the lead's row.

The set lands as one PR by the destination's `method`. The pass verifies
the PR once and gives each task the merged body lists its own landing
receipt from that proof, naming the same PR, head and merge commit, in
the same state write as the lead's. A member the merged body leaves out
is released `dropped` and gets no receipt, because a body edit doesn't
move the head and a green gate could still merge it. A member's landing
is recovered through the branch its claim records, also after that branch
is deleted. The spec issue checklist shows each task's holder and the
set's PR number on that task's line.

On a [queue base](#land-through-a-merge-queue), the set is one queue
entry. Its `unblocks` count and queue-cap rank count the unlanded tasks
that wait on any task of the set, not the set's own tasks, and it can
jump as `ci-speed` when any task in it has the `(**CI-SPEED**)` tag. A
`queue-full` row on the lead shows on each member's row. In a
[stack](#stack-a-task-on-its-prerequisites-pr), the set's PR counts as one
PR, a task can stack on it as on any prerequisite's PR, and a stack merge
lands every task of the set.

A set makes no GitHub call per task beyond what its tasks make as
separate PRs: two calls to claim each task, one claim ref read for each
before landing and one ref delete for each on landing or release. Each
per-PR call, such as the PR read, check and review reads, lens statuses,
base updates and merges, happens once per set.

## Integrate from a shadow repository

A team can run an epic's task PRs in a shadow repository and land the
finished work in the real repository through one final PR. Name the shadow
in `repositories.<key>` and the real repository in `integrations.<key>`.

```json
{
  "specsPath": "specs",
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk-next",
      "base": "main",
      "checks": [
        "test"
      ]
    }
  },
  "integrations": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "ci"
      ],
      "reviews": 1
    }
  }
}
```

`integrations.<key>.repository` defaults to the destination's repository.
Other integration fields default to the destination's values. When the
repositories differ, the shadow's base and the final branch can share a
name. The integration's `checks`, `reviews`, `reviewers`, `reviewRoles`,
`landing` and `shareTaskText` govern the final PR. Task claims, task PRs
and their checks stay in `example/widget-sdk-next`, and the spec issue
stays in the tracker.

Once every task's merge commit is on the shadow's base, `advance` opens the
final PR into `example/widget-sdk:main`.

- If `example/widget-sdk-next` is a fork of `example/widget-sdk`, the PR
  comes from the fork's `main`.
- Otherwise, `advance` pushes the shadow's `main` head to
  `avoozl-final/<epic>/sdk` in `example/widget-sdk` without force and opens
  the PR from that branch.

The PR body names `example/widget-sdk-next:main`. It lists the task PRs
only when the integration sets `shareTaskText`. A shadow integration does
not freeze its source. When the shadow's base moves, the next pass brings
the PR to the new head, and Avoozl requires the final checks and reviews on
that head again. If GitHub refuses the push or the PR, the row shows
`configuration` with GitHub's message.

Avoozl fetches both repositories into its local cache clone to verify the
landing, because GitHub's compare API works only within a fork network.
The final PR head must contain every task's merge commit. A merge commit
that contains the PR head verifies. A squash or rebase merge verifies when
the PR head was up to date with the final base and the merged tree equals
the head's tree. Any other merge shows a `conflict` row naming both
commits. The `waits` row and the receipt give the shadow as `source`.

The GitHub login that runs `advance` needs these permissions:

- Read access to the shadow and the final repository, to fetch both bases.
- Write access to the shadow, to push task branches and manage task PRs.
- Write access to the final repository, to push `avoozl-final/<epic>/<key>`
  when the shadow is not a fork and to merge the final PR with
  `landing: "auto"`. Opening the final PR needs only access to create PRs
  in the final repository.

A counted final reviewer needs write access to the final repository. For
automatic landing, configure strict required checks on the final base as
described in [Verify a landing](#verify-a-landing).

## Sync an integration branch

An integration in its destination's repository keeps its branch current
with its final base. Task PRs into the integration branch then build on the
final base's newest code.

```text
release moves to 9c1e2f0, which widget-integration lacks
  -> pass pushes avoozl-sync/pe/1, a merge of release into widget-integration
  -> sync PR #79 into widget-integration, checks run on the merge commit
  -> pass merges #79 with a merge commit at that head
```

When the integration branch head doesn't contain the final base head, a
writing pass merges the final base head into the integration head with
`git merge --no-ff` in a temporary clone. It pushes the merge commit without
force to `avoozl-sync/<key>/<n>`, where `n` counts the integration's syncs
from 1, and opens one sync PR from that branch into the integration branch,
titled `Sync <final base> into <integration branch>`. The PR comes from a
pushed merge commit, so its checks test the merged code and never show on
the final base's own head.

The sync PR waits for the destination's checks on its head. It gets no
lens, worker, repair or review round. Once they pass, the pass merges the
PR with `merge_method` `merge` and `sha` set to the head it pushed, whatever
the `method` of the destination or the integration. A merge commit keeps
the final base's commits as ancestors of the integration branch, so task
receipts stay valid and the final PR carries only the epic's own changes.
No pass rebases, squashes or force pushes the integration branch.

An open sync PR keeps its head while the final base moves. The next sync
starts after it merges. The newest sync PR on `avoozl-sync/<key>/` belongs
to the integration, whichever epic on the integration branch or person
opened it. While it is open, every epic's pass waits for it and merges it
instead of opening another. Once a person closes it, or squashes it, every
epic's pass shows `paused` or `conflict` for it and starts no sync. A
newest `avoozl-sync/<key>/<n>` branch that has no PR yet, such as one whose
PR GitHub refused, is the sync too, and the next writing pass opens its PR.
Once the integration branch holds a sync head, through its PR's merge or a
person merging the branch, that sync is done, whatever its PR shows.
A new sync takes the number after the newest `avoozl-sync/<key>/` branch or
PR.
The `waits` row `sync/<key>` shows each step:

| Phase | When |
| --- | --- |
| `checks` | The destination's checks are running or failed on the sync head. Avoozl doesn't merge a failed head. |
| `queued` | A task PR into the integration branch has a `landing` row, or has required checks running on a head that holds the integration head. It lands first, and the row names it. |
| `human-merge` | The destination has `landing: "human"`. Merge the named PR with a merge commit. |
| `conflict` | The merge conflicts in the clone, and nothing is pushed until the integration head or the final base head moves. Or a person squashed or rebased the sync PR, and no sync starts until the integration branch holds the sync head. |
| `paused` | A person closed the sync PR without a merge. No sync starts until the PR is reopened. |
| `configuration` | GitHub refused the push, the PR or the merge. The row gives GitHub's message. |

A shadow integration gets no sync PR, since it follows its shadow's base.
No sync PR is built, opened or merged while the integration's head is frozen
for its final PR, as `advance` freezes it once implementation lands.

## Land an integration in rounds

Set `integrations.<key>.every` to land a same-repository integration in
rounds instead of one final PR after every task lands.

```json
{
  "integrations": {
    "pe": {
      "base": "release",
      "method": "merge",
      "every": 5
    }
  }
}
```

`every` is a positive integer, and a policy with any other value fails to
load. When no round of the integration is open, a writing pass starts one
once `every` tasks have verified landings on the integration branch that no
verified round holds, or once every implementation task has landed and one
of them isn't in a verified round. The pass freezes the integration head,
pushes it without force to `avoozl-final/<epic>/<key>/<n>`, where `n`
counts rounds from 1, and opens `Integrate <epic>, round <n>` from that
branch into the final base. Tasks keep landing on the integration branch
while the round waits, and a task that lands after the freeze joins the
next round.

A round lands only this epic's verified work. Each first-parent commit on
the integration branch after the last verified round must be a verified
landing of one of the epic's tasks or a sync PR's merge commit, and the
freeze stops before the first one that isn't. A task PR that lands by
rebase puts one commit per PR commit on the branch, and those count as its
landing while each carries the message of a PR commit not yet matched.
GitHub's rebase drops the PR's merge commits, such as a base update, and
its empty commits, so those need no match. When that leaves too few tasks, the row
shows `conflict` naming the commit, and no round starts.

A round's branch never takes an update, and a final base without a merge
queue verifies only a head that holds it. So on such a base a round
freezes only once the sync PR has brought the final base, and with it the
last round's merge commit, into the integration branch. Until then the row
shows `base-update`. A queue base builds the head on top of its base, so
its rounds don't wait for the sync.

A round's PR verifies as a final PR does, against its frozen head and the
tasks that head holds. The pass records a verified round on the epic's
state with its number, frozen head and receipt, and the next round starts
from there. The epic's final landing, which `publicationTask` and the
epic's close wait for, is the verified round whose head holds every
implementation task's merge commit. An integration with `every` freezes on
its own and leaves the set that a coordinated release freezes together.

Rounds need `method: "merge"`, and `every` fails to load with `squash`,
`rebase` or on a shadow integration. A merge commit lands a round's commits
as they are, and the next sync brings them back as ancestors. A squash
would land the round as one new commit, and the next sync would then
conflict with tasks that changed the same lines after the freeze. A rebase
copies each commit with a new SHA and conflicts the same way. On a queue
base, the queue's rule must also be `MERGE`.

## Review with lenses

A lens is an agent review with a named focus that reports a required status
check. Map each lens ID to the tracker path of its brief under `lenses`,
then list the lenses a destination runs.

```json
{
  "lenses": {
    "conventions": "review/conventions.md",
    "correctness": "review/correctness.md"
  },
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "test"
      ],
      "lenses": [
        "conventions",
        "correctness"
      ]
    }
  }
}
```

Each listed lens adds the required check `avoozl/lens/<id>`, so a task PR
here verifies only when `test`, `avoozl/lens/conventions` and
`avoozl/lens/correctness` succeed on its head. A `tasks.<id>.lenses` list
replaces its destination's list for that task. A lens ID starts with a
letter or digit and may contain letters, digits, `_`, `.` and `-`.

Add an `adversarial` lens to a repo Avoozl drives. Its reviewer tries to
break the PR and fails a head only on a real finding with evidence: an
unmet acceptance line, a reproducible bug, or a test gap that would let a
bug land. Style and taste never fail a head. Copy the brief
[`templates/lenses/adversarial.md`](../templates/lenses/adversarial.md)
into your tracker. This repo's policy runs it from that path.
Only task PRs run lenses. A spec or progress PR needs only its
destination's `checks`. `avoozl/gate` folds lens statuses into its
verdict, so a ruleset that requires `avoozl/gate` needs no lens check of
its own.

Once every other required check passes on an open, non-draft task PR head,
`avoozl advance --json` returns a `reviews` entry for each lens with no
status on that head. A lens with a `pending` status returns again once the
status is 30 minutes old. Each entry has these fields.

- `id` is `<task>/<lens>/<head>/<text>`. `<text>` is the first 12 hex
  digits of a SHA-256 of the task's title and acceptance lines, so a
  revised task gets a fresh review.
- `task`, `lens`, `pullUrl` and `head` name the PR head to review.
- `spec` and `title` name the task in the approved spec.
- `acceptance` lists the task's acceptance lines in spec order. Whatever
  the lens, the reviewer rules `pass` or `fail` on each line by number,
  and any `fail` or skipped line means `changes`, as the
  [epic skill](../skill/avoozl-epic/SKILL.md#review-one-lens) says.
- `brief` holds the lens brief's text from the tracker.
- `writer` gives the task writer's `login` and `session` or run ID when
  the attempt records them.
- `previous` lists this lens's verdicts on earlier heads of the same PR,
  newest first, at most five. Each item has only `head`, `state`
  (`success` or `failure`), the `reviewUrl` its status links to and the
  status time `at`. A pending status isn't listed, and a PR's first lens
  review has an empty list. A pass reads the history from the lens
  statuses on the PR's commits, writes nothing and stores nothing, and
  the history doesn't change the entry `id`. A carried verdict also has
  `carried`, the head whose review it carries.

A lens approval carries to a new head that only merged the base. When
the lens's newest verdict on the PR is `success`, a writing pass compares
both heads with the base head through GitHub's compare API. For a stacked
PR, the base head is the head of the branch below it. The approval
carries when the new head keeps every commit of the reviewed head, every
commit it adds is a merge, no conflict round started from the reviewed
head or those merges, neither compare is cut short, and both list the same
files with the same patches, ignoring hunk line numbers. The pass then
posts `success` for the lens on the new head, linked to the earlier review,
with the description `Carried from <head>: only clean base merges since.`
naming the head that was reviewed. No review entry is returned for it, and
it isn't a new review round. Any other new head, a `changes` verdict, or a
compare that can't show the whole change gets a fresh review as before.
The other required checks still run on the new head, and the lens carries
only once they pass.

```json
{
  "previous": [
    {
      "head": "9c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d",
      "state": "failure",
      "reviewUrl": "https://github.com/example/widget-sdk/pull/18#pullrequestreview-301",
      "at": "2026-12-03T17:40:00Z"
    }
  ]
}
```

The history is context only. The reviewer reads the earlier reviews and
the diff from the newest earlier head, and reports a finding that is still
present as a current finding. It still reviews the whole head against the
brief and every acceptance line, and doesn't approve a head only because
the earlier findings look fixed. On a head with earlier verdicts, it fails
the head only on an earlier finding still present, a real finding in code
changed since the newest earlier head, or an acceptance line still unmet.
It lists any other new finding under **Minor**. Avoozl tracks no findings,
so the PR, its checks and its reviews stay the only record.

The reviewer reports through `avoozl review`. `--start` sets the lens
status to `pending`. `--verdict` posts the body file as a comment review on
that head and sets the status to `success` for `approve` or `failure` for
`changes`, linked to the review. Add `--repo OWNER/TRACKER` from outside
the tracker checkout. The command refuses a head that is no longer the
task PR's head. It finds a stacked PR, whose base is the branch of the
PR below it in its stack.

```sh
avoozl review mapping-generator --lens correctness --head "$HEAD" --start
avoozl review mapping-generator --lens correctness --head "$HEAD" \
  --verdict changes --body review.md
```

A `failure` status sends the task to `repair` with the review link, like a
failing check. A new head has no lens statuses, so every lens runs again.
The driver gives each entry to a new agent, never the writer, and the
entry names the writer so the host can check. Avoozl doesn't prove the
reviewer's independence. A team that needs proof keeps a human review in
`reviews`. A team that runs a review agent in CI can list that job under
`checks` instead.

### Cap review rounds

`reviewRounds` on a destination or `tasks.<id>` caps the review rounds a
task's worker gets. It defaults to 3, and `0` turns the cap off.

```json
{
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "test"
      ],
      "lenses": [
        "adversarial"
      ],
      "reviewRounds": 3
    }
  }
}
```

A review round is a repair round whose feedback holds a failed lens or a
person's requested changes. Rounds for failed CI checks alone, conflict
rounds and steer-only rounds don't count. The count covers every head and
PR of the task's attempt, so a new head doesn't reset it. Each new failed
lens verdict gets its own round until the cap.

Once the task has used its rounds, a pass sends no further round for a
failed lens or requested changes. The task's row is `review-cap`, owned by
the driver, with the unmet findings in `feedback` and a notice.
`avoozl/gate` stays pending on that head and the pass turns off the PR's
auto-merge. The driver rules on it:

- Post a [`steer`](#steer-a-task-by-comment) on the PR for one more
  round. The round carries the findings and the steer, and counts, so the
  next failed head holds again.
- Accept a failed lens verdict as is. The command posts the ruling as a
  comment review and sets the lens status to `success`, linked to it. It
  refuses a head whose lens status isn't `failure`.

  ```sh
  avoozl review union-generator --lens adversarial --head "$HEAD" \
    --verdict accept --body ruling.md
  ```

- Split the leftover findings into a task in a spec PR, then accept.
- Drop the task by removing it from its spec.

A person's requested changes clear only through that person's review.

## Add prompt hooks

A prompt hook is a tracker file whose text Avoozl adds to a worker's
entry for one work event. Map each event to the tracker path of its text
under `prompts`.

```json
{
  "prompts": {
    "start": "prompts/start.md",
    "repair.checks": "prompts/fix-checks.md"
  },
  "repositories": {
    "sdk": {
      "repository": "example/widget-sdk",
      "base": "main",
      "checks": [
        "test"
      ],
      "prompts": {
        "repair.conflict": "prompts/sdk-conflicts.md"
      }
    }
  },
  "tasks": {
    "union-fixtures": {
      "prompts": {
        "start": "prompts/fixtures-start.md"
      }
    }
  }
}
```

Here a new worker on `union-fixtures` gets the text of
`prompts/fixtures-start.md`. A worker repairing a failed check on any task
gets `prompts/fix-checks.md`, and one resolving a conflict in
`example/widget-sdk` gets `prompts/sdk-conflicts.md`.

Each event names a worker request a pass already makes.

| Event | Request | Source |
| --- | --- | --- |
| `start` | `dispatch`, or a local claim in `assignments` | new, retried, resumed or replaced attempt |
| `repair.checks` | `repair` | source kind `check` |
| `repair.review` | `repair` | source kind `review`, including a lens `changes` |
| `repair.conflict` | `repair` | source kind `conflict` |
| `repair.steer` | `repair` | source kind `comment` |

A stacked start is a `dispatch`, so it gets `start`, and a stacked PR's
conflict round gets `repair.conflict`. Landing, auto-merge, base updates,
spec PR updates, the gate and publication have no worker and get no hook.
A `stop` keeps its fixed text, and a lens reviewer gets its lens brief.

A repository destination and `tasks.<id>` take `prompts` of the same
shape. An `integrations` entry doesn't. For each event, a task's path
replaces its destination's, and a destination's path replaces the
policy's, as a task's lens list replaces its destination's. Each event
keeps one text, so put both texts in one file to send both. Set an
event's path to `null` to turn its hook off at that level.

```json
{
  "tasks": {
    "union-fixtures": {
      "prompts": {
        "repair.checks": null
      }
    }
  }
}
```

A hook path follows the lens brief path rule. An unknown event or a path
a lens brief couldn't use fails to load the policy. A pass reads hook
text from the tracker at the same commit it reads lens briefs from, never
from a task branch or PR head, so a worker that edits a hook file in its
PR changes nothing until that PR lands. A missing hook file, or one over
16 KiB, fails the pass with an error that names the event and the path.

The pass joins the text of each selected hook, in the table's order with
a blank line between, into the assignment's `prompt`. A repair round with
a failed check and a steer carries the `repair.checks` text, then the
`repair.steer` text. The next entry built after a hook changes carries
the new text, with no new attempt or resent request.

A hook only adds instructions. No check reads a hook, and Avoozl never
tests whether a worker followed one. To enforce a rule, add a check or a
[lens](#review-with-lenses).

## Recover a stalled epic

Run `avoozl status SPEC --json`. Each task row has a phase, owner, next
action and next check time (`phase.until`). Look in `waits` for integration
and progress PRs. An active pass updates one attention comment on the epic
issue as blockers appear or clear.

- `ready` or `dispatch-unknown` waits trigger a notice at 20 minutes.
  Inspect the tracker's claim refs and the existing run.
- `running` means the worker has the task. Reconnect to that worker after
  30 minutes or three sweeps, whichever is longer.
- For `checks`, inspect CI on the named head. For `base-update`, check
  that GitHub accepted the update the row names. `queued` names the PR
  ahead in line and needs nothing. `merge-queue` names the PR's position
  and entry state in GitHub's merge queue. `queue-full` names the count,
  the cap, its source and the PR's place while it waits for
  [room in the queue](#cap-the-entries-in-a-queue), and needs nothing;
  it raises no notice. A pass alerts after 30
  minutes plus one sweep in the same phase or continuously observed across
  checks, base updates, repairs and landing on a PR. A new head keeps that elapsed time. An
  observed human gate or explicit pause ends the continuous wait.
- `repair` gives the worker the failed check or change request on the
  existing PR. Each entry in `feedback` names the check or reviewer, links
  to GitHub and identifies the affected commit. When the same check fails
  on a later head, `repair-failed` gives the owner both SHAs. A failed
  lens instead gets a new round per verdict until
  [the cap](#cap-review-rounds), where the row is `review-cap`. After the
  worker pushes a fix for a review, `human-review` names the reviewer who
  requested it. A new change request goes back to the same worker.
- For `human-review`, `human-merge`, `human-host` or `manual`, ask the
  named owner for the decision. `reminderMinutes` sets the reminder
  interval (default 1,440).
- `conflict` and `configuration` trigger an immediate notice. The row
  identifies the evidence to inspect and the next action. A base conflict
  the worker couldn't resolve names the PR, both heads and the paths.

For a laptop handoff, inspect the claims, pause the epic, then stop the
owning session's workers. From that login and session, release its claims
and resume. The next holder can adopt the existing branch and start commit.

```sh
avoozl handoff union-mapping --json
avoozl handoff union-mapping --pause --session "$SESSION_ID"
# Stop this session's workers before releasing its claims.
avoozl handoff union-mapping --release --session "$SESSION_ID"
avoozl handoff union-mapping --resume --session "$SESSION_ID"
```

To investigate a slow epic, inspect the verified landings for that epic.

```sh
avoozl status union-mapping --json | jq '.performance[] | {cohort, waitWindows}'
```

`waitWindows.recent` covers up to ten landings under the same destination,
base, check set, reviewer requirements and landing mode. `previous` covers
up to ten immediately before them. Each window gives the median minutes
from observed readiness to dispatch and the median total observed wait
per task for CI and for review. Each metric includes its own sample count.
A pass can miss an entire wait between observations. A missing wait adds
no sample, and an empty sample has a `null` median.

`investigate` flags ten comparable landings whose median ready-to-merge
time, excluding observed human waits, exceeds twice `baselineMinutes`.
Without that setting, a pass uses the previous ten comparable landings
as its baseline. The median must more than double and increase by at
least one `sweepMinutes` interval. A single stalled PR can alert before
anything lands.

On an active watch, the driver inspects the affected PR or run, takes
an in-scope recovery action on the existing claim, and checks its outcome
on the next pass. A performance alert includes the baseline and longest
observed machine wait. Compare the pickup, CI and review medians to locate
the delay. A fix to shared CI goes through the team's ordinary review
process, with a timing target that later runs can verify.

During a watch, the driver also samples successful builds for repeated
costs. `rows[].checks` gives the successful required checks on an open
task PR. Each check names its head and its `runs` give the check URLs and
start and finish times when available. Verified merges retain those entries
in `rows[].artifact.checks`. A status context has no timed run. Older
receipts can omit `runs`. Use the PR or worker logs for step-level evidence.

When a `checks` row raises a stall notice, or a PR has waited in the merge
queue for 30 minutes plus one sweep, the pass reads where each unfinished
required check spent its time. A `checks` row reads the PR head. A
`merge-queue` row reads the commit GitHub built for the queue entry.

```sh
avoozl status union-mapping --json | jq '.rows[] | {task, delay}'
```

Each `delay` entry names the check, the commit and the branch or queue ref
the measured run built. It includes the run's queue entry time and attempt
count. Each `path` job records its creation, runner start, completion and
runner labels. The path walks back from the required verdict through the
job that finished last before each job was created. A queued job's start
time comes from its status, because GitHub can report a placeholder start.
`minutes` splits the elapsed time into runner wait, execution, scheduling
gaps and unknown time. These parts add up to `elapsed`, so no wait counts
twice. Jobs off the path don't count.

| `kind` | Evidence | Advice |
| --- | --- | --- |
| `runner-wait` | Path jobs waited longest for runners | Build fewer speculative merge candidates or cancel jobs for dead queue refs |
| `execution` | Path jobs spent longest running | Inspect the build or test steps of the slowest job |
| `rebuilt` | The workflow built the same commit on an earlier ref | Cancel jobs for replaced queue refs |
| `repeated` | A push run builds a commit whose `merge_group` run of the same workflow passed | Skip push runs on commits the merge queue built |
| `unknown` | Time before the first path job can't be tied to a job | Inspect the run |
| `missing` | No check run reports yet | Check the workflow's triggers |
| `external` | The check isn't a GitHub Actions job | Inspect the check's own page |
| `unavailable` | GitHub refused the read | Inspect the PR's checks |

A `rebuilt` entry counts time only from the current run and lists the
earlier runs in `superseded`. `baselineMinutes` gives the check's median
run time on the epic's verified landings. Each entry's `evidence` links to
the job or run behind its advice. The advice changes nothing a pass does.

A diagnosed commit costs two REST reads, its check runs and its workflow
runs, plus one jobs read for each workflow run behind a slow check. GraphQL
has no job creation times, runner labels or attempts. A `merge-queue` row
adds one GraphQL queue read for each base. Each read happens once a pass,
and unchanged reads answer from the ETag cache. Gate runs don't diagnose.

The driver compares equivalent runs before quoting savings. A team's yes
delegates the proposed fix. When the change needs new scope, the driver
opens a one-task spec PR and waits for its merge before implementation. It
reports the verified fix PR and measured result under the existing policy.
See [Measure and fix repeated build work](../skill/avoozl-epic/references/build-savings.md).
