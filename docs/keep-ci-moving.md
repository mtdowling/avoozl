# Keep CI moving

Avoozl keeps an epic landing when CI is slow. It builds fewer heads, lets
only the PR that lands next rebuild, orders GitHub's merge queue and
measures where each slow check spent its time.

```sh
avoozl status union-mapping --json | jq '.rows[] | {task, phase, delay}'
```

This page names each feature and setting and when to use it. The linked
sections in [GitHub workflow](github-workflow.md) give the full rules.

## Match the symptom to a lever

| You see | Start with |
| --- | --- |
| Serial tasks in one phase each pay for CI, lenses and a queue entry | [Land serial tasks in one PR](#land-serial-tasks-in-one-pr) |
| Every PR reruns CI each time `main` moves | [Rebuild one PR at a time](#rebuild-one-pr-at-a-time) |
| A queue entry waits for runners while entries behind it can't change | [Cap the queue](#cap-the-queue) |
| `main` is red and every queue group fails with it | [Jump the queue](#jump-the-queue) |
| A CI fix PR that isn't a task's PR waits behind a red queue | [Jump a PR the driver names](#jump-a-pr-the-driver-names) (in progress) |
| Each `(**PARALLEL**)` lane pays its own queue run | [Fold parallel lanes into a train](#fold-parallel-lanes-into-a-train) (in progress) |
| A check is slow and you don't know why | [Measure the delay](#measure-the-delay) |
| CI averages over 30 minutes on every PR | [Fix the cause](#fix-the-cause) |

## Build less

### Land serial tasks in one PR

A writing pass claims a ready task and the serial tasks after it in the
same list as a set, gives the set to one worker and lands it as one PR.
The set pays for one CI run, one lens review, one base update and one
queue entry per head, where separate PRs would pay for one each.

```text
### Phase 2: Parser
- [ ] `p-read`   Read the token table           <- lead
- [ ] `p-report` Report unknown tokens          <- member
- [ ] `p-name`   Name the file in each report   <- member
  -> one branch, one worker, one PR, one CI run per head
```

`tasksPerPull` caps a set and defaults to 8. A phase heading or a
`(**PARALLEL**)` group ends a set, so each parallel lane forms its own.
Lower `tasksPerPull` to keep PRs small for review, and set
`tasks.<id>.tasksPerPull` to 1 to land a task alone. See
[Land related tasks in one PR](github-workflow.md#land-related-tasks-in-one-pr).

### Keep reviews across clean base merges

A lens approval carries to a new head when the update only merged the
base cleanly, so a base update reruns CI but no lens. The merge queue
carries the head's lenses and reviews to each queued commit. See
[Review with lenses](github-workflow.md#review-with-lenses).

### Coalesce gate runs

`avoozl/gate` runs one at a time. A run that finds a newer run already
started skips the queue, and a run with another waiting behind it ends
with success at once, so a burst of events queues about one run and never
marks `main` red with cancelled runs. See
[Workflows and setup](gate.md#workflows-and-setup).

Avoozl's own `.github/workflows/test.yml` skips a PR's test matrix when
the push run on the same head already tested the tree. A team with both
`push` and `pull_request` triggers can copy that pattern. The delay
diagnosis reports the opposite waste as `repeated`.

## Rebuild one PR at a time

On a base without a merge queue, a pass updates one behind PR per base
at a time, the one that ranks first by the queue cap's
[rank](github-workflow.md#update-a-pr-behind-its-base). The other behind
PRs show `queued` and name the PR ahead. CI reruns only on the PR that
lands next.

```text
#41 lands next  -> base-update, checks run again
#42, #43        -> queued behind #41, no CI run
#41 merges      -> #42 gets the update
```

A pass waits while a required check on the head is pending and requests
one update per pair of PR head and base head. Some `landing: human` PRs
stay behind their base, since a person's merge accepts that. See
[Update a PR behind its base](github-workflow.md#update-a-pr-behind-its-base).

## Land through a merge queue

When the base's rules include a `merge_queue` rule with `ALLGREEN`
grouping and the destination's `method`, the pass makes no base updates.
GitHub tests each queued PR on top of the base and the PRs ahead of it,
and the gate posts on each queued commit, so the tested commit is the
commit that lands. [Use a merge queue](gate-setup.md#use-a-merge-queue)
lists the rules to set, and
[Land through a merge queue](github-workflow.md#land-through-a-merge-queue)
gives the full behavior.

Before a round that pushes, the pass takes a queued PR out of the queue,
because GitHub refuses pushes to a queued branch. When GitHub removes a
PR itself, the row shows GitHub's reason, and no pass adds that PR again
for the same heads.

### Jump the queue

A jump puts a PR at the front of the queue, and GitHub rebuilds every
group behind it. A pass jumps a PR only for one of these reasons.

| Reason | When | Why it pays |
| --- | --- | --- |
| `base-red` | A required check failed on the base head, and the PR passed it | Every group fails anyway |
| `unblocks` | At least `queueJumpUnblocks` unlanded tasks wait on the PR's task | The waiting tasks outnumber the rebuilt groups |
| `ci-speed` | The task title ends with `(**CI-SPEED**)` | Each rebuilt group runs with faster CI |

A queue has at most one jump in flight, and each PR head jumps at most
once. The jumping login needs the **Jump to the front of the queue**
permission. Without it, the pass adds the PR normally and posts one
notice. Each jump gets a PR comment that names its reason and counts.

Tag a task `(**CI-SPEED**)` when it makes CI faster. Avoozl never judges
build time from a diff, so the tag is the only signal. Set `queueJump` to
`off` when people order the queue by hand, and raise `queueJumpUnblocks`
when `unblocks` jumps rebuild too often. See
[Jump a PR to the front of the queue](github-workflow.md#jump-a-pr-to-the-front-of-the-queue).

### Cap the queue

An entry past the runners' capacity waits unbuilt, its worker can't push
to it, and each failure ahead rebuilds it. A pass lets a PR into a queue
base only while the queue has room. The rest show `queue-full`, where
their workers can still push and their rounds need no dequeue.

```text
core-dev queue: cap 1, #60 building
  #61: "Waiting for room in the core-dev merge queue: 1 of 1 entries,
        cap measured from 4 builds, 1st in line."
```

Held PRs enter in this order: `base-red`, then `(**CI-SPEED**)`, then the
most waiting tasks, then the earliest ready, then the lowest PR number.

`queueCap` defaults to `auto`, which measures the cap from queue builds
that took over 30 minutes plus one sweep. A sample's capacity is its
building entries scaled by execution time over execution plus runner
wait. The cap is the median of at least 3 samples from the last 24
hours, so it falls while runners are swamped and climbs one step at a
time once they keep up. Set a number to fix the cap, or `off` to hold no
PR. See [Cap the entries in a queue](github-workflow.md#cap-the-entries-in-a-queue).

## Measure the delay

When a `checks` row raises a stall notice, or a PR waits in the queue for
30 minutes plus one sweep, a pass reads where each unfinished required
check spent its time. `minutes` splits the elapsed time into runner wait,
execution, scheduling and unknown time, and `kind` names the cause.

| `kind` | Next step |
| --- | --- |
| `runner-wait` | Build fewer queue candidates, or cancel jobs for dead queue refs |
| `execution` | Inspect the slowest job's build or test steps |
| `rebuilt` | Cancel jobs for replaced queue refs |
| `repeated` | Skip push runs on commits the merge queue built |

To compare a slow epic with its own history, read its performance
cohorts.

```sh
avoozl status union-mapping --json | jq '.performance[] | {cohort, waitWindows}'
```

`waitWindows` compares the median pickup, CI and review waits of the
last ten comparable landings with the ten before them. `investigate`
flags a median ready-to-merge time over twice `baselineMinutes`, or over
twice the previous window when `baselineMinutes` is unset. See
[Recover a stalled epic](github-workflow.md#recover-a-stalled-epic).

## Fix the cause

The [epic skill](../skill/avoozl-epic/SKILL.md) has the driver act on
these measurements during a watch.

- When CI averages over 30 minutes of run time, the driver asks once
  whether to pause the epic and bring CI under 30 minutes first. When it
  can't, the driver records the measured average and the reason on the
  epic's tracking issue and stops asking for that repository.
- When the queue backs up, the driver cancels runs for superseded heads,
  fixes duplicate triggers and missing `concurrency` groups, starts no
  new work while the queue drains and lands the PR closest to merging.
- When a check is red on the base too, the driver starts one fix worker
  for the base.
- When green builds repeat expensive work, the driver times comparable
  runs, prices the saving and lands an accepted fix through its own spec.
  See [Measure and fix repeated build work](../skill/avoozl-epic/references/build-savings.md).

## Settings

```json
{
  "sweepMinutes": 5,
  "baselineMinutes": 45,
  "repositories": {
    "core": {
      "repository": "example/core",
      "base": "core-dev",
      "checks": [
        "test"
      ],
      "tasksPerPull": 4,
      "queueJump": "auto",
      "queueJumpUnblocks": 5,
      "queueCap": "auto"
    }
  }
}
```

| Setting | Scope | Default | Change it when |
| --- | --- | --- | --- |
| `tasksPerPull` | Destination, `tasks.<id>` | 8 | PRs grow too large to review, or a task must land alone (1) |
| `queueJump` | Destination | `auto` | People order the queue by hand (`off`) |
| `queueJumpUnblocks` | Destination | 3 | `unblocks` jumps rebuild too often |
| `queueCap` | Destination | `auto` | You want a fixed cap, or no hold (`off`) |
| `(**CI-SPEED**)` | Task title | None | The task makes CI faster |
| `sweepMinutes` | Policy | 5 | Your driver wakes on another interval |
| `baselineMinutes` | Policy | Previous ten landings | You have a ready-to-merge target |
| `queueTrain` | Destination | `off` | In progress: parallel lanes should share a queue run |
| `integrations.<key>.every` | Integration | Unset | In progress: the final PR should land every N tasks |

## In progress

These features are approved in the
[merge queue](../specs/todo/delivery/merge-queue.md) and
[shadow integration](../specs/todo/delivery/shadow-integration.md) specs
and are being built. Their settings and commands aren't in a release yet.

### Jump a PR the driver names

**In progress** in
[#1541](https://github.com/mtdowling/avoozl/pull/1541).

A pass jumps only task PRs, so a CI fix that isn't a task's PR can wait
behind a red queue. `avoozl queue jump` lets the driver jump an open PR
into a queue base for `base-red`, or with `--unblocks <task>` for a
blocked task whose spec file the PR changes.

```sh
avoozl queue jump example/core#252
avoozl queue jump example/core#269 --unblocks residual-handlers
```

The command applies the same limits as a pass, including one jump in
flight per queue and one jump per head, and works under `landing: human`.
It exits with status 1 and writes nothing when a check refuses. See
[Requirement MQ11](../specs/todo/delivery/merge-queue.md#requirement-mq11-jump-only-for-a-reason-that-pays-off).

### Fold parallel lanes into a train

**In progress** in
[#1539](https://github.com/mtdowling/avoozl/pull/1539).

GitHub builds every queue entry on its own, so each `(**PARALLEL**)` lane
pays its own queue run. A train is one PR whose head merges the lanes'
heads, so the queue builds them once.

```text
lanes #71, #72 and #73 are green and landing
  -> train PR from avoozl-train/parser/lanes/1 merges all three heads
  -> CI runs on the train head, then once in the queue
  -> each lane's tasks verify from the train's merge commit
```

A train of `k` lanes costs one extra branch run and saves `k - 1` queue
runs, so it pays from three lanes up, or from two when branch checks cost
less than queue checks. Set `queueTrain` to the fewest lanes a train
takes. It defaults to `off` and refuses `method: rebase`. A lane whose
head moves, a failed check on the train or a removal from the queue
breaks the train, and the lanes land alone. See
[Requirement MQ24](../specs/todo/delivery/merge-queue.md#requirement-mq24-fold-sibling-lanes-into-a-train).

### Land a final PR through a merge queue

**In progress** in
[#1538](https://github.com/mtdowling/avoozl/pull/1538).

A final integration PR into a queue base enters the queue like a task
PR, takes one place in the cap's line after `base-red` and verifies from
its merge commit. Until then it waits for a base update that a queue
base never gets. See
[Requirement SI7](../specs/todo/delivery/shadow-integration.md#requirement-si7-land-a-final-pr-through-a-merge-queue).

### Land an integration in rounds

**In progress** in
[#1538](https://github.com/mtdowling/avoozl/pull/1538).

With `integrations.<key>.every` set, a pass opens a final PR each time
that many tasks land on the integration branch, instead of one at the
end. Task PRs keep landing while a round waits for its checks and the
queue, and later tasks join the next round. Rounds need `method: merge`.
See
[Requirement SI5](../specs/todo/delivery/shadow-integration.md#requirement-si5-land-an-integration-in-rounds).
