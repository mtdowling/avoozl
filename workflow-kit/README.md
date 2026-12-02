# Workflow kit

The kit is a set of sample repositories with the answers a runner must give for
each, and scenarios that check what runners do over time. Any runner can read
it, because a case is plain files and one JSON document. The
[scenarios page](../docs/github-workflow-scenarios.md) shows every case as
Given, When and Then.

```text
workflow-kit/cases/serial-list-next/
  case.json
  repo/.kiro/specs/parser/tasks.md
```

`repo/` is the specs branch's tree. `case.json` holds the rest:

```json
{
  "title": "A task waits for the one above it",
  "rules": [
    "3.1",
    "12.1",
    "15.1"
  ],
  "runner": {
    "login": "acme-alice",
    "defaultBranch": "main"
  },
  "origin": {
    "branches": [
      "main"
    ],
    "behind": []
  },
  "issues": {
    "parser": [
      "acme-alice"
    ]
  },
  "expect": {
    "ready": [
      "parser/p-2"
    ],
    "claim": {
      "branch": "avoozl/parser/p-2",
      "base": "main",
      "mergeBase": false
    }
  }
}
```

| Field | Meaning |
| --- | --- |
| `rules` | The numbered rules of workflow v1 the case checks |
| `runner` | The login the runner acts as, and the repository's default branch |
| `origin.branches` | Every branch on origin, claim branches and lease refs included |
| `origin.behind` | Integration branches that do not yet hold the default branch's head |
| `origin.conflicts` | Integration branches into which the default branch does not merge cleanly |
| `origin.leases` | Each task's leases as `{generation, ageHours}`, by `spec/task`, with `released: true` on a released lease |
| `origin.claimAgeHours` | Hours since each claim branch's newest commit, by `spec/task` |
| `origin.graph` | The commits a case names, as `{commit: [parents]}` |
| `origin.heads` | The head commit of each branch the case reads, by branch name |
| `origin.taskFiles` | For an integration branch, the specs whose task file it holds. A branch missing here holds every spec's |
| `origin.mergedPullHeads` | Head ref names of merged pull requests, claim branches GitHub deleted included |
| `issues` | Each spec's issue assignees, by spec name. A spec missing here has no issue |
| `stops` | The specs whose issue carries a writer's stop label |
| `labels` | Each spec issue's label changes, oldest first, by spec name, as `{event, name, by}` with `event` `labeled` or `unlabeled` |
| `issueList` | Present on marker cases: each issue's `number`, `state`, `author`, `author_association` and `body` |
| `writers` | The logins with write access, when a case needs to tell them from strangers |
| `readers` | The logins with read access only |
| `repositories` | The repositories the runner runs specs for, when it runs more than one |
| `queueLimit` | Present on deferral cases (12.3): the finished patches in one repository at which the runner defers new claims there |
| `queues` | Present on deferral cases: each repository's finished patches that wait on checks, review or landing. A spec belongs to the repository its front matter's `repo` names |
| `symlinks` | Symlinks in `repo/`, as path to target, made when the case is read |
| `labeledIssues` | Present on labeled issue cases: each issue's `number`, `title`, `body`, `state`, `assignees`, `editedAt` and `events` as `{event, name, by, at}`, where `at` and `editedAt` are hours into the day |
| `issueLanding` | The labeled issue whose task lands, by `number`, and `after`, the fields of the issue that change before it lands |
| `labeledPulls` | Present on labeled pull request cases: each pull request's `number`, `title`, `body`, `state`, `base`, `headRef`, `head`, `author`, `assignees`, `editedAt`, `files`, `events` as `{event, name, by, at}`, and its head branch's `pushes` as `{after, by, at, type}` |
| `pullLanding` | The labeled pull request checked again right before a merge, by `number`, and `after`, the fields that change before that check |
| `publish` | Present on publishing cases: the approved `spec`, its approving `commit`, who merged its pull request (`mergedBy`), that pull request's `assignees`, and `existing`, a writer's open spec issue |
| `autoMerge` | Present on auto-merge cases: what the pull request `waiting` for (`checks` or `review`), and how many commits its head is `behind` the base |
| `feedback` | Present on feedback routing cases (21): the `source` as `{kind, number}` with `task` for a `pull` request, `labeled: true` for a labeled issue, or `spec` for a spec issue; the `items` as `{key, kind, author, authorType, at, body, posted, hidden}`, where `key` is `kind:id`, `kind` is `review`, `line` or `comment`, `authorType` is `User` (unset) or `Bot`, and `posted` and `hidden` are unset or true; the `claims`, the tasks with a claim as `spec/task` or `issue-<n>`; `lease`, the `Feedback:` lines of the lease commits as `pull 41 through T key key`; `holder` false when another runner of the login holds the newest lease; `handoff` true when the runner takes the next lease first; `done` true when every claimed task is done; `bots`, the repository's listed bots; `ticks`, how often the runner reads and delivers (1 unset); and `answers`, the worker's `{item, answer, note, suggestion}` for the first claim. A stopped spec uses `stops` and `issues` |
| `early` | Present on early review cases (22): `setting`, the repository's `landing.earlyReview` (true unset), and `pr`, its `landing.pr` (`draft` unset); `holder` false when another runner holds the newest lease; the `checkpoints` as `{commit, ready, underway, criteria, taken}`, where `commit` is a name the case gives the commit, `criteria` are the positions of the task's acceptance and `taken` says an earlier tick already took the checkpoint; the content `hits` as `{checkpoint, file, line, rule}`; `done` true when the worker then reports done and verification passes; and `checks`, the required check's `conclusion` and whether it `started` `before` or `after` the pull request left draft |
| `review` | Present on review output cases: the `task`, the reviewed `commit` and the spec issue's number, `issue` |
| `approvers` | The logins that may approve a spec, with `history` |
| `approvalTrust` | `github` (unset) or `branch-protection`, the repository's setting for rule 7.2 |
| `history` | The specs branch's commits, oldest first, each `{commit, author}` and, when GitHub says so, `mergedBy` (who merged its pull request) and `signer` (who signed it with a verified signature). `author` is the login the commit's author email names, which proves nothing under `github`. The files a commit changes are under `commits/<commit>/` |
| `land` | Present on landing cases: the task, the landing `mode`, `pr`, whether `checks` pass, whether the base moved, and the `claim` as `{start, head, pull}`, where `pull` is `{merged, head}` for a merged pull request of the claim branch |
| `push` | Present on takeover and stop cases: the claim `branch` and each runner's push, `{runner, head}` |
| `revision` | Present on revision cases: the `task` and the `lease` text it recorded, `{title, acceptance}` |
| `manual` | Present on manual task cases: the `task` |
| `actions` | Present on section 20 cases: the actions a runner is asked to take |
| `resume` | Present on resume cases: the task, and the runners that act as one login and try to take its claim, in the order their creates reach GitHub |
| `expect` | The probes the runner answers |
| `expectFail` | A probe the runner is known to fail, with the task that fixes it |
| `runners` | Present on scenarios: each runner's name and the login it acts as |
| `landing` | Present on scenarios: the landing `mode`, and `pr` for `pr` mode |
| `repository` | Present on scenarios: `deleteBranchOnMerge`, whether GitHub deletes a pull request's head branch when it merges |
| `steps` | Present on scenarios: what the runners do, in order |
| `then` | Present on scenarios: the state the steps end in, in place of `expect` |
| `variants` | Other inputs for the same case, by name, each holding the fields it replaces |

A box marked `x` in `repo/` is ticked on the specs branch. `runner.specsBranch`
names the specs branch when it is not the default branch,
`runner.staleHours` sets the hours after which a claim or lease is stale,
`runner.labels` holds the repository's `require`, `exclude` and `stop` label
settings, and `runner.localOnly` says the repository has no GitHub remote.

A case with no `history` has every spec approved. A case with a `history` has
the commits it lists, and `repo/` holds the files as the last commit leaves
them. A spec is approved as rule 7.3 says, with the authors in `approvers`.

## Probes

| Probe | A runner answers with |
| --- | --- |
| `violations` | For each spec name, the sorted rule numbers its text breaks |
| `approved` | For each spec name, whether its current text is approved |
| `ready` | The ready tasks as `spec/task`, the one to take first at the front, deferred tasks included |
| `waiting` | The ready tasks the runner defers because their repository's queue is full (12.3), as `spec/task`, in `ready` order |
| `claim` | The claim branch for the first ready task that is not waiting, the branch it starts from, and whether the default branch is merged in first, or `null` when nothing is claimed |
| `run` | The run a claim of the first ready task takes, as `spec/task`, first member first (23.1) |
| `claimEach` | The claim `branches` of each ready task claimed in turn, and `baseMerges`, how many times the default branch was merged into an integration branch for them |
| `resume` | For the `resume` task, the `holder` runner that gets the lease or `null`, the `lease` ref it creates or `null`, and the runners that `stopped` |
| `landed` | Whether the `land` claim holds landed work, from its graph |
| `push` | For each runner of `push`, `accepted` or `rejected`, or `held` when the task's spec is stopped |
| `revision` | `land` when the lease's text is the task's current approved text, else `redo-or-stop` |
| `manualTick` | The `branch` a person ticks the `manual` task on |
| `limits` | For each of `actions`, the section 20 rule it breaks, or `null` |
| `landing` | The `action`, `base`, `tick`, `mergeBase` and `deleteClaimBranch` for the `land` task, and `mergeGuard` `head-sha` when the runner merges a pull request, or only `{"action": "none"}` when checks fail, or only `{"action": "hold"}` while its spec is stopped |
| `specIssues` | For each spec name, the number of the issue that is its spec issue, or `null` |
| `duplicates` | The numbers of the issues the runner closes as duplicates, in order |
| `groupTicks` | For each spec name, the IDs of the groups the runner ticks in their own commit, open groups whose children are all ticked |
| `issueTasks` | The labeled issues that are tasks, each `{task, branch}` with its claim branch |
| `issueClose` | `closed` when landing the `issueLanding` task closes its issue, else `open` |
| `pullTasks` | The labeled pull requests that are tasks, each `{task, branch, head, held}` with its claim branch, its authorized head, and whether the run gate holds it |
| `pullMerge` | `merge` when the `pullLanding` pull request still authorizes its head right before a merge, else `hold` |
| `published` | The spec issue the runner creates for `publish`, as `{assignees}`, or `null` |
| `autoMerge` | `armed` when the runner arms GitHub auto-merge on the pull request, else `not-armed` |
| `reviewOutput` | Each write the runner makes to GitHub for the `review` round, as `{kind, number, namesTask, namesCommit}`, where `kind` is `comment` or `review` |
| `deliver` | For each task, as `spec/task` or `issue-<n>`, the keys the runner delivers to its worker, in the order sent, once for each time. A task with nothing delivered is left out |
| `show` | Each key the runner shows and does not deliver, as `{key, why}`, sorted by key, where `why` is `hidden`, `not-counted`, `after-done` or `spec`. Items still waiting for delivery are not listed |
| `scope` | After the worker's `answers`: `decisions`, the number of decisions for a person, and `specChanged`, whether the runner changed any spec text |
| `done` | The claimed tasks that are done after the feedback, as `spec/task` |
| `earlyPush` | The checkpoint commits that reached the claim branch in the case's tick, each `{commit, fastForward}` |
| `earlyOpen` | The pull requests the runner opened in the tick, each `{draft, base}` |
| `earlyEdit` | The checkpoint each body edit of the tick names, as the case's commit name |
| `earlyReady` | Whether the runner marked a pull request ready for review |
| `earlyRefuse` | Each refused checkpoint as `{checkpoint, rules}`, with no matched text |
| `earlyWaiting` | After a done task's landing step, what it waits for (`draft`, `checks` or `merge`), or `null` |
| `earlyMerged` | Whether the runner merged the pull request in that step |

A case checks only the probes in its `expect`. `landing.action` is one of
`fast-forward-base`, `open-draft-pull-request`, `open-pull-request`,
`open-and-merge-pull-request`, `push-claim-branch`, `tick-landed-work` or
`none`. For `tick-landed-work`, `base` is the done branch that gets the tick.

A case belongs to the required profile unless one of its `rules` is in an
optional part of the workflow page's optional parts table. A runner runs the
cases of the required profile and of each optional part it supports.

## Scenarios

A scenario has `steps` and `then` in place of `expect`. Each step names a
runner and one of the actions in the [adapter contract](#adapter-contract), and
the runners take turns in the order the steps list. Two runners race for one
task like this:

```json
{
  "runners": {
    "A": "acme-alice",
    "B": "acme-alice"
  },
  "steps": [
    {
      "runner": "A",
      "do": "next"
    },
    {
      "runner": "B",
      "do": "next"
    },
    {
      "runner": "A",
      "do": "claim",
      "expect": {
        "claimed": "avoozl/parser/p-2"
      }
    },
    {
      "runner": "B",
      "do": "claim",
      "expect": {
        "claimed": null
      }
    }
  ],
  "then": {
    "claims": {
      "A": "parser/p-2",
      "B": null
    },
    "leaseHolder": {
      "parser/p-2": "A"
    }
  }
}
```

A step's `expect` lists keys of its own result, and the scenario fails at the
first step that differs. A step with `"pause": true` leaves its runner idle
while the steps after it run, until the runner's next step. A scenario fails
when a paused runner never acts again.

`then` lists the probes of the final state. Each is judged like a snapshot
probe, and `expectFail` can mark one.

| Probe | The final state |
| --- | --- |
| `claims` | For each runner that claimed, the task it holds or `null` |
| `leaseHolder` | For each listed task, the runner that made its newest lease |
| `leases` | For each listed task, the lease generations on origin |
| `lease` | For each listed task, its newest lease commit's `subject`, whether its `Start:` line is the default branch's head (`startsAtBase`), its `Task:` line and its `Done:` lines, and for a serial run `members`, the IDs of its `Member:` lines |
| `branches` | The claim branches on origin, sorted |
| `rejectedPushes` | The runners with a push that GitHub rejected, sorted |
| `ticked` | The tasks ticked on their done branches, sorted |
| `pullRequests` | For each pull request's head branch, its `state`, who merged it and whether the merge has a verified signature |
| `ready` | The ready tasks, as `next` answers them at the end |

A case with `variants` is also run once per variant. A variant replaces the
fields it names, such as `runners`, `steps` and `then`, and adds its `title`
after the case's.

## Adapter contract

A runner takes part in a scenario by implementing the actions below. Each takes
the step's arguments, acts as the step's runner against the repository and
GitHub, and returns the keys listed. The runner decides each action as the
[workflow](../docs/github-workflow.md) says, so a rule it does not follow
shows as a failed probe.

| `do` | Arguments | The runner | Returns |
| --- | --- | --- | --- |
| `next` | | Reads the specs and GitHub, and ranks the ready tasks (13) | `ready` |
| `claim` | `task` (default: the first of `next`), `members` | Creates the claim branch and the first lease (15.1), for a task that is ready (12.2). With `members`, the later members of a serial run as `spec/task`, the lease gains their `Member:` blocks (23.5) | `claimed`, the branch or `null`, and `base` and `lease` |
| `readLeases` | `task` | Reads the generations of the task's leases (15.3) | `generations` |
| `renew` | `task`, `afterHours`, `wait` | Renews its lease on the task `afterHours` after the scenario starts (15.6). With `wait`, `{until, reason}`, the lease commit gains `Wait:` and `Reason:` lines after the `Done:` lines | `wait`, the `Wait:` time the newest lease commit carries, or `null` |
| `takeOver` | `task`, `afterHours` | Takes the next lease of a claim on a spec assigned to its login, which the clock `afterHours` after its last commit makes stale, and pushes its takeover commit (15.7, 15.8) | `holder`, whether it took the lease, and `lease` |
| `push` | `task` or `branch`, `files` | Pushes a commit to the task's claim branch, or to `branch`, never forced | `push`, `accepted` or `rejected` |
| `land` | `task`, `mode`, `pr`, `checks`, `interrupt` | Decides the landing from the mode and the checks, ticks, and lands (16, 17). `interrupt: "before-tick"` stops after the work reaches the base and before the tick | `action`, and `landed` or `pull` |
| `recover` | `task` | Reads whether the claim holds landed work, then ticks it on its done branch and deletes the claim branch and leases (16.5). Run again, it finds nothing left to do | `action`, `landed`, and `writes`, how many branches it made, moved or deleted and pull requests it opened or merged on GitHub |
| `mergePr` | `task` | Merges the task's open pull request at its head, as the step's runner (a person, in the scenarios) | `merged` |
| `deleteBranch` | `task` or `branch` | Deletes a claim branch with its leases, as a person does (15.4) | `deleted` |
| `restart` | | Starts again with an empty cache, reads the claim branches and leases back from GitHub, and knows its own claims by their leases (15.7) | `claims`, the tasks it holds |
| `shorten` | `task`, `keep` | Renews its lease on the run's first member with only the first `keep` later members' `Member:` blocks, as a `blocked` member with no commit does (23.10) | `members`, the later members kept |

A `push` with `branch` and `files` writes each file, so a scenario changes
an approved task text this way. A `land` step first compares the task text its
lease recorded with the text now approved (15.10), and returns `action: "none"`
with `revision: "redo-or-stop"` when they differ. For a serial run it returns
`action: "hold"` when a later member changed, was ticked on its done branch
or has a claim branch of its own (23.6, 23.7), and otherwise ticks every
member.

### Avoozl's adapter

Avoozl's adapter is `src/app/test/workflow-kit-adapter.ts` for snapshot
cases and `src/app/test/workflow-kit-scenario.ts` for scenarios. Both call
Avoozl's own code. A case's specs are written to a temporary checkout and
read by Avoozl's spec folder reader. The ready list comes from Avoozl's parser,
its assignee, label filter and stop readers over a workspace cache in memory,
and its ranking. The claim uses Avoozl's claim base and claim calls. Spec
issue markers go through its permission-checked reader, and labeled issues,
spec issue publishing, auto-merge and review output go through their own
readers and writers (`workflow-kit-github.ts`) over a fake GitHub API.

Scenarios run against a bare local git
repository with a fake GitHub API over it (`workflow-kit-world.ts`). The fake
API keeps pull requests, merges with `merged_by`, deletes a head branch when
the repository says so, and signs the commits it makes. A rejected push is
git's own answer. Nothing uses a network or a real GitHub, so the scenarios run
in CI as they do on a laptop.

The `takeOver` step reads the claims, resumes the claim when its lease is
stale or released, and pushes the takeover commit, as Avoozl's tick does.
The `push` and `land` steps go through Avoozl's push and merge helpers,
which read the claim's leases first. The stale holder scenario checks that
the old holder's push is rejected.

## Running it

`load.ts` exports `readCases()`, which returns each case with its `files`, and
`judge(case, got)`, which compares a runner's answers with `expect` and returns
`pass`, `fail`, `expected-fail` or `unexpected-pass` for each probe.

Avoozl runs the kit in `src/app/test/workflow-kit.test.ts` as part of its
tests, and the same test fails when the scenarios page is out of date. Run
`npm run kit:docs` to write it again. An `expectFail` entry names an open
task in the repository's specs. The test fails when the probe passes or
the named task is closed. Remove the entry once the task lands.
