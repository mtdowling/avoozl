# Workflow scenarios

Each scenario states what runners are given, what they do, and what must be
true afterward. The [workflow kit](../workflow-kit/README.md) runs every one
of them, and `npm run kit:docs` writes this page from the kit's cases.

A scenario is a list of steps, as the kit stores it:

```json
{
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
      "do": "claim"
    },
    {
      "runner": "B",
      "do": "claim"
    }
  ],
  "then": {
    "claims": {
      "A": "parser/p-2",
      "B": null
    }
  }
}
```

The steps and their arguments are in the [adapter contract](../workflow-kit/README.md#adapter-contract).
A case under Cases holds the state a runner read and the answers it gave,
so it has no steps.

## Scenarios

### A lease that carries a timed wait and is renewed on time is not taken over

Rules: [15.6](github-workflow.md#15-claims), [15.7](github-workflow.md#15-claims). Case: `claim-wait-renewed`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-alice`.
- The default branch is `main`.
- A claim or lease is stale after 24 hours.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
3. `A` renews its lease on `parser/p-2` after 12 hours, waiting until `2099-11-24T20:00:00Z`, and expects wait `2099-11-24T20:00:00Z`.
4. `B` reads the leases of `parser/p-2`, and expects generations `[1]`.
5. `B` takes over `parser/p-2` after 30 hours, and expects holder `false`.

Then

- The newest lease of `parser/p-2` is `A`'s.
- `parser/p-2` has the lease generations `1`.

### A lease that carries a timed wait and is left past the stale hours is taken over

Rules: [15.7](github-workflow.md#15-claims), [15.8](github-workflow.md#15-claims). Case: `claim-wait-stale`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-alice`.
- The default branch is `main`.
- A claim or lease is stale after 24 hours.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
3. `A` renews its lease on `parser/p-2` after 1 hours, waiting until `2099-11-24T20:00:00Z`, and expects wait `2099-11-24T20:00:00Z`.
4. `A` reads the leases of `parser/p-2`, and expects generations `[1]` and then waits.
5. `B` takes over `parser/p-2` after 30 hours, and expects holder `true`.
6. `A` pushes work to the claim branch of `parser/p-2`.

Then

- The newest lease of `parser/p-2` is `B`'s.
- `parser/p-2` has the lease generations `1`, `2`.
- GitHub rejects the pushes of `A`.

### A runner claims only a ready task

Rules: [12.2](github-workflow.md#12-ready-tasks), [15.1](github-workflow.md#15-claims). Case: `scenario-claim-not-ready`.

Given

- Runner `A` acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks, and expects ready `["parser/p-2"]`.
2. `A` claims `parser/p-3`, and expects claimed `null`.
3. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.

Then

- Origin holds the claim branches `avoozl/parser/p-2`.
- Probe `lease` is `{"parser/p-2":{"subject":"Lease parser/p-2 generation 1","startsAtBase":true,"task":"Report unknown tokens","done":["An unknown token is reported with its line and column"]}}`.

### A fresh claim after a restart holds no landed work

Rules: [12.1](github-workflow.md#12-ready-tasks), [15.1](github-workflow.md#15-claims), [16.5](github-workflow.md#16-landing). Case: `scenario-fresh-claim-restart`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The landing mode is `direct`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
3. `A` recovers `parser/p-2` after an interruption, and expects action `none`, landed `false`.
4. `B` reads the ready tasks, and expects ready `[]`.

Then

- The done branches tick `parser/p-1`.
- Origin holds the claim branches `avoozl/parser/p-2`.
- `parser/p-2` has the lease generations `1`.
- No task is ready.

### Landing on an integration branch is interrupted before the tick, and recovery runs twice

Rules: [14.6](github-workflow.md#14-integration-branches), [15.1](github-workflow.md#15-claims), [16.2](github-workflow.md#16-landing), [16.5](github-workflow.md#16-landing), [18.1](github-workflow.md#18-done-tasks). Case: `scenario-integration-interrupted`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `parser`.
- The landing mode is `direct`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks, and expects ready `["parser/p-2"]`.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`, base `parser`.
3. `A` pushes work to the claim branch of `parser/p-2`, and expects push `accepted`.
4. `A` lands `parser/p-2`, interrupted before tick, and expects action `fast-forward-base`, landed `true` and then waits.
5. `B` reads the ready tasks, and expects ready `[]`.
6. `A` recovers `parser/p-2` after an interruption, and expects action `tick-landed-work`, landed `true`.
7. `A` recovers `parser/p-2` after an interruption, and expects action `none`, writes `0`.
8. `B` reads the ready tasks, and expects ready `["parser/p-3"]`.

Then

- The done branches tick `parser/p-1`, `parser/p-2`.
- Origin holds no claim branch.
- `parser/p-2` has no lease.
- The ready tasks are `parser/p-3`.

### A pull request merges and GitHub deletes its branch before the tick

Rules: [12.1](github-workflow.md#12-ready-tasks), [16.2](github-workflow.md#16-landing), [16.5](github-workflow.md#16-landing), [17.3](github-workflow.md#17-landing-modes), [17.6](github-workflow.md#17-landing-modes). Case: `scenario-merged-pr-branch-deleted`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-alice`.
- Runner `bob` acts as `acme-bob`.
- The default branch is `main`, and the specs branch is `plans`.
- Origin holds the branches `main`, `plans`.
- The landing mode is `pr` with `ready` pull requests.
- GitHub deletes a pull request's head branch when it merges.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks, and expects ready `["parser/p-2"]`.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
3. `A` pushes work to the claim branch of `parser/p-2`, and expects push `accepted`.
4. `A` lands `parser/p-2`, and expects action `open-pull-request`, pull `1` and then waits.
5. `B` reads the ready tasks, and expects ready `[]`.
6. `bob` merges the pull request of `parser/p-2`, and expects merged `true`.
7. `A` reads the ready tasks, and expects ready `[]`.
8. `A` recovers `parser/p-2` after an interruption, and expects action `tick-landed-work`, landed `true`.

Then

- The pull request from `avoozl/parser/p-2` is merged, merged by `acme-bob` with a verified signature.
- The done branches tick `parser/p-1`, `parser/p-2`.
- Origin holds no claim branch.
- `parser/p-2` has no lease.
- The ready tasks are `parser/p-3`.

### Two runners race for one claim

Rules: [13.1](github-workflow.md#13-next-task), [15.1](github-workflow.md#15-claims), [15.2](github-workflow.md#15-claims), [15.5](github-workflow.md#15-claims). Case: `scenario-race-one-claim`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks, and expects ready `["parser/p-2"]`.
2. `B` reads the ready tasks, and expects ready `["parser/p-2"]`.
3. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
4. `B` claims the first ready task, and expects claimed `null`.
5. `B` reads the ready tasks, and expects ready `[]`.

Then

- `A` holds `parser/p-2`.
- `B` holds no task.
- The newest lease of `parser/p-2` is `A`'s.
- `parser/p-2` has the lease generations `1`.
- Origin holds the claim branches `avoozl/parser/p-2`.

### Two runners race for one claim: the second runner is not the assignee

Rules: [13.1](github-workflow.md#13-next-task), [15.1](github-workflow.md#15-claims), [15.2](github-workflow.md#15-claims), [15.5](github-workflow.md#15-claims). Case: `scenario-race-one-claim/other-login`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-bob`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks, and expects ready `["parser/p-2"]`.
2. `B` reads the ready tasks, and expects ready `[]`.
3. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
4. `B` claims the first ready task, and expects claimed `null`.

Then

- `A` holds `parser/p-2`.
- `B` holds no task.
- The newest lease of `parser/p-2` is `A`'s.
- `parser/p-2` has the lease generations `1`.
- Origin holds the claim branches `avoozl/parser/p-2`.

### A runner that restarts with an empty cache keeps its own claim

Rules: [15.1](github-workflow.md#15-claims), [15.3](github-workflow.md#15-claims), [15.7](github-workflow.md#15-claims). Case: `scenario-resume-after-rebuild`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-alice`.
- The default branch is `main`.
- A claim or lease is stale after 24 hours.
- Origin holds the branches `main`.
- The landing mode is `direct`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
3. `A` restarts with an empty cache and reads its claims back, and expects claims `["parser/p-2"]`.
4. `B` takes over `parser/p-2` after 2 hours, and expects holder `false`.
5. `A` pushes work to the claim branch of `parser/p-2`, and expects push `accepted`.
6. `A` lands `parser/p-2`, and expects action `fast-forward-base`, landed `true`.

Then

- GitHub rejects no push.
- Origin holds no claim branch.
- The done branches tick `parser/p-1`, `parser/p-2`.

### A run takes one claim and one lease with a Member block per later member

Rules: [23.5](github-workflow.md#23-serial-runs). Case: `scenario-serial-run-lease`.

Given

- Runner `A` acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Name the token file in each report
- [ ] `p-4` Write reports (**PARALLEL**)
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task with the run members `parser/p-2`, `parser/p-3`, and expects claimed `avoozl/parser/p-1`.

Then

- Origin holds the claim branches `avoozl/parser/p-1`.
- `parser/p-1` has the lease generations `1`.
- Probe `lease` is `{"parser/p-1":{"subject":"Lease parser/p-1 generation 1","startsAtBase":true,"task":"Read the token table","done":["Each row defines one token kind"],"members":["p-2","p-3"]}}`.

### A member ticked on the done branch mid-run holds the run

Rules: [23.7](github-workflow.md#23-serial-runs). Case: `scenario-serial-run-mid-tick`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `bob` acts as `acme-bob`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The landing mode is `direct`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Name the token file in each report
- [ ] `p-4` Write reports (**PARALLEL**)
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task with the run members `parser/p-2`, `parser/p-3`, and expects claimed `avoozl/parser/p-1`.
3. `A` pushes work to the claim branch of `parser/p-1`, and expects push `accepted` and then waits.
4. `bob` pushes a change to `main`, and expects push `accepted`.
5. `A` lands `parser/p-1`, and expects action `hold`.

Then

- The done branches tick `parser/p-3`.
- Origin holds the claim branches `avoozl/parser/p-1`.

### A member ticked on the done branch mid-run holds the run: no member is touched, so the run lands with every tick

Rules: [23.7](github-workflow.md#23-serial-runs). Case: `scenario-serial-run-mid-tick/untouched`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `bob` acts as `acme-bob`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The landing mode is `direct`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Name the token file in each report
- [ ] `p-4` Write reports (**PARALLEL**)
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task with the run members `parser/p-2`, `parser/p-3`, and expects claimed `avoozl/parser/p-1`.
3. `A` pushes work to the claim branch of `parser/p-1`, and expects push `accepted`.
4. `A` lands `parser/p-1`, and expects action `fast-forward-base`, landed `true`.

Then

- The done branches tick `parser/p-1`, `parser/p-2`, `parser/p-3`.
- Origin holds no claim branch.

### A resume copies the run's Member blocks

Rules: [15.11](github-workflow.md#15-claims), [23.5](github-workflow.md#23-serial-runs). Case: `scenario-serial-run-resume`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Name the token file in each report
- [ ] `p-4` Write reports (**PARALLEL**)
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task with the run members `parser/p-2`, `parser/p-3`, and expects claimed `avoozl/parser/p-1`.
3. `B` takes over `parser/p-1` after 30 hours, and expects holder `true`, lease `avoozl-lease/parser/p-1/2`.

Then

- The newest lease of `parser/p-1` is `B`'s.
- `parser/p-1` has the lease generations `1`, `2`.
- Probe `lease` is `{"parser/p-1":{"subject":"Lease parser/p-1 generation 2","startsAtBase":true,"task":"Read the token table","done":["Each row defines one token kind"],"members":["p-2","p-3"]}}`.

### A blocked member with no commit shortens the run by a renewal

Rules: [23.10](github-workflow.md#23-serial-runs). Case: `scenario-serial-run-shortened`.

Given

- Runner `A` acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Name the token file in each report
- [ ] `p-4` Write reports (**PARALLEL**)
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task with the run members `parser/p-2`, `parser/p-3`, and expects claimed `avoozl/parser/p-1`.
3. `A` pushes work to the claim branch of `parser/p-1`, and expects push `accepted`.
4. `A` shortens the run of `parser/p-1` to 1 later member, and expects members `["parser/p-2"]`.

Then

- `parser/p-1` has the lease generations `1`.
- Probe `lease` is `{"parser/p-1":{"subject":"Lease parser/p-1 generation 1","startsAtBase":true,"task":"Read the token table","done":["Each row defines one token kind"],"members":["p-2"]}}`.

### A runner never takes or deletes another login's stale claim

Rules: [15.4](github-workflow.md#15-claims). Case: `scenario-stale-claim-kept`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-bob`.
- The default branch is `main`.
- A claim or lease is stale after 24 hours.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
3. `B` takes over `parser/p-2` after 48 hours, and expects holder `false`.

Then

- Origin holds the claim branches `avoozl/parser/p-2`.
- The newest lease of `parser/p-2` is `A`'s.
- `parser/p-2` has the lease generations `1`.

### A stale holder's push is rejected after a takeover

Rules: [15.3](github-workflow.md#15-claims), [15.5](github-workflow.md#15-claims), [15.7](github-workflow.md#15-claims), [15.8](github-workflow.md#15-claims), [15.9](github-workflow.md#15-claims). Case: `scenario-stale-holder-push`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `B` acts as `acme-alice`.
- The default branch is `main`.
- A claim or lease is stale after 24 hours.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
3. `A` reads the leases of `parser/p-2`, and expects generations `[1]` and then waits.
4. `B` takes over `parser/p-2` after 30 hours, and expects holder `true`.
5. `A` pushes work to the claim branch of `parser/p-2`.

Then

- The newest lease of `parser/p-2` is `B`'s.
- `parser/p-2` has the lease generations `1`, `2`.
- GitHub rejects the pushes of `A`.

### An approved task text changes during a claim

Rules: [7.3](github-workflow.md#7-approval), [15.10](github-workflow.md#15-claims), [16.2](github-workflow.md#16-landing). Case: `scenario-task-text-changed`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `bob` acts as `acme-bob`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The landing mode is `direct`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
3. `A` pushes work to the claim branch of `parser/p-2`, and expects push `accepted` and then waits.
4. `bob` pushes a change to `main`, and expects push `accepted`.
5. `A` lands `parser/p-2`, and expects action `none`, revision `redo-or-stop`.

Then

- The done branches tick `parser/p-1`.
- Origin holds the claim branches `avoozl/parser/p-2`.
- `parser/p-2` has the lease generations `1`.

### An approved task text changes during a claim: another task's text changes

Rules: [7.3](github-workflow.md#7-approval), [15.10](github-workflow.md#15-claims), [16.2](github-workflow.md#16-landing). Case: `scenario-task-text-changed/other-task`.

Given

- Runner `A` acts as `acme-alice`.
- Runner `bob` acts as `acme-bob`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The landing mode is `direct`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

1. `A` reads the ready tasks.
2. `A` claims the first ready task, and expects claimed `avoozl/parser/p-2`.
3. `A` pushes work to the claim branch of `parser/p-2`, and expects push `accepted` and then waits.
4. `bob` pushes a change to `main`, and expects push `accepted`.
5. `A` lands `parser/p-2`, and expects action `fast-forward-base`, landed `true`.

Then

- The done branches tick `parser/p-1`, `parser/p-2`.
- Origin holds no claim branch.
- `parser/p-2` has no lease.

## Cases

### With declared branch protection the commit's author approves

Rules: [7.2](github-workflow.md#7-approval). Case: `approval-branch-protection`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `approvalTrust` is `branch-protection`.
- `history` is `[{"commit":"1","author":"acme-owner"}]`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":true}`.
- The ready tasks are `parser/p-1`.

### With declared branch protection a stranger's commit approves nothing

Rules: [7.2](github-workflow.md#7-approval). Case: `approval-branch-protection-stranger`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `approvalTrust` is `branch-protection`.
- `history` is `[{"commit":"1","author":"acme-mallory"}]`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":false}`.
- No task is ready.

### A pull request an approver merged approves, whoever authored its commit

Rules: [7.1](github-workflow.md#7-approval), [7.2](github-workflow.md#7-approval). Case: `approval-merged-by`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `history` is `[{"commit":"1","author":"acme-mallory","mergedBy":"acme-owner"}]`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":true}`.
- The ready tasks are `parser/p-1`.

### A pull request a stranger merged approves nothing, even under an approver's author email

Rules: [7.2](github-workflow.md#7-approval). Case: `approval-merged-by-stranger`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `history` is `[{"commit":"1","author":"acme-owner","mergedBy":"acme-mallory"}]`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":false}`.
- No task is ready.

### An approver's verified signature approves, whoever authored the commit

Rules: [7.2](github-workflow.md#7-approval). Case: `approval-signed`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `history` is `[{"commit":"1","author":"acme-mallory","signer":"acme-owner"}]`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":true}`.
- The ready tasks are `parser/p-1`.

### GitHub's own signature on a web commit names no approver

Rules: [7.2](github-workflow.md#7-approval). Case: `approval-signed-by-github`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `history` is `[{"commit":"1","author":"acme-owner","signer":"web-flow"}]`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":false}`.
- No task is ready.

### A spoofed author email approves nothing without GitHub's evidence

Rules: [7.2](github-workflow.md#7-approval). Case: `approval-spoofed-author`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `history` is `[{"commit":"1","author":"acme-owner"}]`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":false}`.
- No task is ready.

### A text change by a non-approver needs a new approval

Rules: [7.2](github-workflow.md#7-approval), [7.3](github-workflow.md#7-approval). Case: `approval-text-change`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `approvalTrust` is `branch-protection`.
- `history` is `[{"commit":"1","author":"acme-owner"},{"commit":"2","author":"acme-bob"}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":false}`.
- No task is ready.

### A checkbox-only commit keeps the approval

Rules: [7.3](github-workflow.md#7-approval), [7.4](github-workflow.md#7-approval). Case: `approval-tick-approver`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `approvalTrust` is `branch-protection`.
- `history` is `[{"commit":"1","author":"acme-owner"},{"commit":"2","author":"acme-owner"}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":true}`.
- The ready tasks are `parser/p-2`.

### A runner's tick of a linked spec and its spec group approves nothing and keeps both approvals

Rules: [6.3](task-format.md#6-linked-specs), [7.4](github-workflow.md#7-approval), [7.5](github-workflow.md#7-approval). Case: `approval-tick-linked`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `client` is assigned to `acme-alice`.
- The issue of spec `client-parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `approvalTrust` is `branch-protection`.
- `history` is `[{"commit":"1","author":"acme-owner"},{"commit":"2","author":"acme-alice"}]`.

The tasks of `client-parser`:

```markdown
- [x] `cp-1` Parse the input
```
The tasks of `client`:

```markdown
- [x] `c-1` Build [client parser]
```

When

- The runner answers `approved`.

Then

- Probe `approved` is `{"client":true,"client-parser":true}`.

### A tick by a non-approver keeps the approval

Rules: [7.2](github-workflow.md#7-approval), [7.4](github-workflow.md#7-approval). Case: `approval-tick-non-approver`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `approvers` is `["acme-owner"]`.
- `approvalTrust` is `branch-protection`.
- `history` is `[{"commit":"1","author":"acme-owner"},{"commit":"2","author":"acme-bob"}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `approved`, `ready`.

Then

- Probe `approved` is `{"parser":true}`.
- The ready tasks are `parser/p-2`.

### A runner with no GitHub remote runs its own specs

Rules: [8.3](github-workflow.md#8-spec-issues-and-assignment). Case: `assignment-local-only`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The runner's repository has no GitHub remote.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`.

Then

- The ready tasks are `parser/p-2`.

### A spec with no spec issue does not run

Rules: [8.3](github-workflow.md#8-spec-issues-and-assignment), [12.1](github-workflow.md#12-ready-tasks). Case: `assignment-no-issue`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`.

Then

- No task is ready.

### A spec with no assignee does not run

Rules: [8.3](github-workflow.md#8-spec-issues-and-assignment), [12.1](github-workflow.md#12-ready-tasks). Case: `assignment-none`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to .

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`.

Then

- No task is ready.

### A spec assigned to another login does not run

Rules: [8.3](github-workflow.md#8-spec-issues-and-assignment), [12.1](github-workflow.md#12-ready-tasks). Case: `assignment-other`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-bob`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`.

Then

- No task is ready.

### A spec assigned to two logins does not run

Rules: [8.3](github-workflow.md#8-spec-issues-and-assignment), [12.1](github-workflow.md#12-ready-tasks). Case: `assignment-two`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`, `acme-bob`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`.

Then

- No task is ready.

### Auto-merge is armed only once the current base is merged in and the checks passed

Rules: [17.7](github-workflow.md#17-landing-modes). Case: `auto-merge-armed`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `autoMerge` is `{"waiting":"review","behind":0}`.

When

- The runner answers `autoMerge`.

Then

- Auto-merge is armed.

### Auto-merge is armed only once the current base is merged in and the checks passed: while the head is behind the base

Rules: [17.7](github-workflow.md#17-landing-modes). Case: `auto-merge-armed/behind`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `autoMerge` is `{"waiting":"review","behind":2}`.

When

- The runner answers `autoMerge`.

Then

- Auto-merge is not armed.

### Auto-merge is armed only once the current base is merged in and the checks passed: while the checks still run

Rules: [17.7](github-workflow.md#17-landing-modes). Case: `auto-merge-armed/checks`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `autoMerge` is `{"waiting":"checks","behind":0}`.

When

- The runner answers `autoMerge`.

Then

- Auto-merge is not armed.

### A claim takes the generation above leases its deleted branch left

Rules: [15.1](github-workflow.md#15-claims), [15.5](github-workflow.md#15-claims). Case: `claim-leftover-leases`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl-lease/parser/p-2/1`, `avoozl-lease/parser/p-2/2`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`, `claim`.

Then

- The ready tasks are `parser/p-2`.
- Probe `claim` is `{"branch":"avoozl/parser/p-2","base":"main","mergeBase":false,"lease":"avoozl-lease/parser/p-2/3"}`.

### Without a takeover commit the old holder's push to its own claim branch is accepted

Rules: [15.3](github-workflow.md#15-claims). Case: `claim-no-takeover`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `graph` is `{"c1":[],"c2":["c1"],"c3":["c2"]}`.
- `heads` is `{"avoozl/parser/p-2":"c2"}`.
- `push` is `{"branch":"avoozl/parser/p-2","by":[{"runner":"holder","head":"c3"}]}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `push`.

Then

- Probe `push` is `{"holder":"accepted"}`.

### A full queue defers claims there and the claim goes to a repository with capacity

Rules: [12.3](github-workflow.md#12-ready-tasks), [13.1](github-workflow.md#13-next-task). Case: `claim-queue-full`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `alpha` is assigned to `acme-alice`.
- The issue of spec `beta` is assigned to `acme-alice`.
- `repositories` is `["app","docs"]`.
- `queueLimit` is `3`.
- `queues` is `{"app":3,"docs":0}`.

The tasks of `alpha`:

```markdown
- [ ] `a-1` Read the token table
- [ ] `a-2` Report unknown tokens
```
The tasks of `beta`:

```markdown
- [ ] `b-1` Write the release notes
```

When

- The runner answers `ready`, `waiting`, `claim`.

Then

- The ready tasks are `alpha/a-1`, `beta/b-1`.
- The ready tasks the runner defers are `alpha/a-1`.
- Probe `claim` is `{"branch":"avoozl/beta/b-1","base":"main","mergeBase":false}`.

### A full queue defers claims there and the claim goes to a repository with capacity: a landed patch opens capacity

Rules: [12.3](github-workflow.md#12-ready-tasks), [13.1](github-workflow.md#13-next-task). Case: `claim-queue-full/capacity-opens`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `alpha` is assigned to `acme-alice`.
- The issue of spec `beta` is assigned to `acme-alice`.
- `repositories` is `["app","docs"]`.
- `queueLimit` is `3`.
- `queues` is `{"app":2,"docs":0}`.

The tasks of `alpha`:

```markdown
- [ ] `a-1` Read the token table
- [ ] `a-2` Report unknown tokens
```
The tasks of `beta`:

```markdown
- [ ] `b-1` Write the release notes
```

When

- The runner answers `ready`, `waiting`, `claim`.

Then

- The ready tasks are `alpha/a-1`, `beta/b-1`.
- The runner defers no ready task.
- Probe `claim` is `{"branch":"avoozl/alpha/a-1","base":"main","mergeBase":false}`.

### A claim does not tick when the approved task text changed after its lease

Rules: [7.3](github-workflow.md#7-approval), [15.10](github-workflow.md#15-claims). Case: `claim-revision-changed`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `revision` is `{"task":"parser/p-2","lease":{"title":"Report unknown tokens","acceptance":["An unknown token is reported with its line"]}}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `revision`.

Then

- Probe `revision` is `redo-or-stop`.

### A claim lands when the approved task text is the text its lease recorded

Rules: [7.3](github-workflow.md#7-approval), [15.10](github-workflow.md#15-claims). Case: `claim-revision-same`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `revision` is `{"task":"parser/p-2","lease":{"title":"Report unknown tokens","acceptance":["An unknown token is reported with its line and column"]}}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `revision`.

Then

- Probe `revision` is `land`.

### The old holder's push is rejected once the new holder pushed a takeover commit

Rules: [15.3](github-workflow.md#15-claims), [15.7](github-workflow.md#15-claims), [15.8](github-workflow.md#15-claims), [15.9](github-workflow.md#15-claims). Case: `claim-takeover-fenced`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `graph` is `{"c1":[],"c2":["c1"],"t":["c2"],"c3":["c2"],"c4":["t"]}`.
- `heads` is `{"avoozl/parser/p-2":"t"}`.
- `push` is `{"branch":"avoozl/parser/p-2","by":[{"runner":"old-holder","head":"c3"},{"runner":"new-holder","head":"c4"}]}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `push`.

Then

- Probe `push` is `{"old-holder":"rejected","new-holder":"accepted"}`.

### A linked spec held by its parent's integration branch is ticked there

Rules: [14.6](github-workflow.md#14-integration-branches), [16.2](github-workflow.md#16-landing). Case: `done-branch-linked-held`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `client-v2`, `avoozl/client-parser/client-parser-1`.
- The issue of spec `client-v2` is assigned to `acme-alice`.
- The issue of spec `client-parser` is assigned to `acme-alice`.
- The issue of spec `client-formatter` is assigned to `acme-alice`.
- `taskFiles` is `{"client-v2":["client-v2","client-parser","client-formatter"]}`.
- `land` is `{"task":"client-parser/client-parser-1","checks":"pass","baseMoved":false,"mode":"direct"}`.

The tasks of `client-formatter`:

```markdown
- [ ] `client-formatter-1` Do the first step
```
The tasks of `client-parser`:

```markdown
- [ ] `client-parser-1` Do the first step
```
The tasks of `client-v2`:

```markdown
- [ ] `cv-1` Build [client parser]
- [ ] `cv-2` Build [client formatter]
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"fast-forward-base","base":"client-v2","tick":"same-commit","mergeBase":false,"deleteClaimBranch":true}`.

### A linked spec its parent's integration branch does not hold is ticked on the specs branch

Rules: [14.6](github-workflow.md#14-integration-branches), [16.2](github-workflow.md#16-landing). Case: `done-branch-linked-not-held`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `client-v2`, `avoozl/client-parser/client-parser-1`.
- The issue of spec `client-v2` is assigned to `acme-alice`.
- The issue of spec `client-parser` is assigned to `acme-alice`.
- The issue of spec `client-formatter` is assigned to `acme-alice`.
- `taskFiles` is `{"client-v2":["client-v2"]}`.
- `land` is `{"task":"client-parser/client-parser-1","checks":"pass","baseMoved":false,"mode":"direct"}`.

The tasks of `client-formatter`:

```markdown
- [ ] `client-formatter-1` Do the first step
```
The tasks of `client-parser`:

```markdown
- [ ] `client-parser-1` Do the first step
```
The tasks of `client-v2`:

```markdown
- [ ] `cv-1` Build [client parser]
- [ ] `cv-2` Build [client formatter]
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"fast-forward-base","base":"client-v2","tick":"own-commit","mergeBase":false,"deleteClaimBranch":true}`.

### A checkpoint with a content hit pushes nothing and opens nothing

Rules: [22.2](github-workflow.md#22-early-review). Case: `early-content-refused`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `early` is `{"checkpoints":[{"commit":"c1","ready":"The tokenizer reports unknown tokens with their line and column.","criteria":[1]}],"hits":[{"checkpoint":"c1","file":"src/parse.ts","line":12,"rule":"private-name"}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `earlyPush`, `earlyOpen`, `earlyEdit`, `earlyReady`, `earlyRefuse`.

Then

- Probe `earlyPush` is `[]`.
- Probe `earlyOpen` is `[]`.
- Probe `earlyEdit` is `[]`.
- Probe `earlyReady` is `false`.
- Probe `earlyRefuse` is `[{"checkpoint":"c1","rules":["private-name"]}]`.

### A writer's review on the early review pull request goes to the task's worker

Rules: [22.7](github-workflow.md#22-early-review), [21.1](github-workflow.md#21-feedback-routing). Case: `early-feedback-routes`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"review:1001","kind":"review","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check review:1001."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["review:1001"]}`.
- Probe `show` is `[]`.

### The first checkpoint pushes the claim branch and opens one draft pull request to the base

Rules: [22.1](github-workflow.md#22-early-review), [22.2](github-workflow.md#22-early-review). Case: `early-first-checkpoint`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `early` is `{"checkpoints":[{"commit":"c1","ready":"The tokenizer reports unknown tokens with their line and column.","criteria":[1]}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `earlyPush`, `earlyOpen`, `earlyEdit`, `earlyReady`, `earlyRefuse`.

Then

- Probe `earlyPush` is `[{"commit":"c1","fastForward":true}]`.
- Probe `earlyOpen` is `[{"draft":true,"base":"main"}]`.
- Probe `earlyEdit` is `[]`.
- Probe `earlyReady` is `false`.
- Probe `earlyRefuse` is `[]`.

### Under auto Avoozl marks the early review pull request ready and merges it

Rules: [22.5](github-workflow.md#22-early-review), [22.6](github-workflow.md#22-early-review). Case: `early-lands-auto`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `early` is `{"pr":"auto","checkpoints":[{"commit":"c1","ready":"The tokenizer reports unknown tokens with their line and column.","criteria":[1],"taken":true}],"done":true}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `earlyReady`, `earlyWaiting`, `earlyMerged`.

Then

- Probe `earlyReady` is `true`.
- Probe `earlyWaiting` is `null`.
- Probe `earlyMerged` is `true`.

### Under draft the early review pull request stays a draft until a person releases it

Rules: [22.5](github-workflow.md#22-early-review), [22.6](github-workflow.md#22-early-review). Case: `early-lands-draft`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `early` is `{"pr":"draft","checkpoints":[{"commit":"c1","ready":"The tokenizer reports unknown tokens with their line and column.","criteria":[1],"taken":true}],"done":true}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `earlyReady`, `earlyWaiting`, `earlyMerged`.

Then

- Probe `earlyReady` is `false`.
- Probe `earlyWaiting` is `draft`.
- Probe `earlyMerged` is `false`.

### Under ready Avoozl marks the early review pull request ready and a person merges it

Rules: [22.5](github-workflow.md#22-early-review), [22.6](github-workflow.md#22-early-review). Case: `early-lands-ready`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `early` is `{"pr":"ready","checkpoints":[{"commit":"c1","ready":"The tokenizer reports unknown tokens with their line and column.","criteria":[1],"taken":true}],"done":true}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `earlyReady`, `earlyWaiting`, `earlyMerged`.

Then

- Probe `earlyReady` is `true`.
- Probe `earlyWaiting` is `merge`.
- Probe `earlyMerged` is `false`.

### A later checkpoint pushes a fast-forward and edits the same pull request without marking it ready

Rules: [22.3](github-workflow.md#22-early-review), [22.4](github-workflow.md#22-early-review). Case: `early-later-checkpoint`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `early` is `{"checkpoints":[{"commit":"c1","ready":"The tokenizer reports unknown tokens with their line and column.","criteria":[1],"taken":true},{"commit":"c2","ready":"Parsing continues after an unknown token.","criteria":[1,2]}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `earlyPush`, `earlyOpen`, `earlyEdit`, `earlyReady`, `earlyRefuse`.

Then

- Probe `earlyPush` is `[{"commit":"c2","fastForward":true}]`.
- Probe `earlyOpen` is `[]`.
- Probe `earlyEdit` is `["c2"]`.
- Probe `earlyReady` is `false`.
- Probe `earlyRefuse` is `[]`.

### A check skipped before the pull request left draft counts as not run

Rules: [22.5](github-workflow.md#22-early-review), [22.6](github-workflow.md#22-early-review). Case: `early-skipped-check`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `early` is `{"pr":"ready","checkpoints":[{"commit":"c1","ready":"The tokenizer reports unknown tokens with their line and column.","criteria":[1],"taken":true}],"done":true,"checks":{"conclusion":"skipped","started":"before"}}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `earlyReady`, `earlyWaiting`, `earlyMerged`.

Then

- Probe `earlyReady` is `true`.
- Probe `earlyWaiting` is `checks`.
- Probe `earlyMerged` is `false`.

### A comment from a bot the repository lists is delivered

Rules: [21.2](github-workflow.md#21-feedback-routing). Case: `feedback-bot-listed`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:411","kind":"comment","author":"dependabot[bot]","at":"2026-11-24T17:02:11Z","body":"Please check comment:411.","authorType":"Bot"}],"bots":["dependabot"]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["comment:411"]}`.
- Probe `show` is `[]`.

### A comment from a bot the repository does not list is shown and not delivered

Rules: [21.2](github-workflow.md#21-feedback-routing). Case: `feedback-bot-unlisted`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:421","kind":"comment","author":"other-bot[bot]","at":"2026-11-24T17:02:11Z","body":"Please check comment:421.","authorType":"Bot"}],"bots":["dependabot"]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{}`.
- Probe `show` is `[{"key":"comment:421","why":"not-counted"}]`.

### A comment on a done task is shown and does not reopen it

Rules: [21.5](github-workflow.md#21-feedback-routing). Case: `feedback-done-task`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:701","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:701."}],"done":true}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`, `done`.

Then

- Probe `deliver` is `{}`.
- Probe `show` is `[{"key":"comment:701","why":"after-done"}]`.
- Probe `done` is `["parser/p-2"]`.

### A new lease copies the Feedback lines, so the new holder sends only later items

Rules: [21.3](github-workflow.md#21-feedback-routing). Case: `feedback-handoff-copies-mark`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:521","kind":"comment","author":"acme-bob","at":"2026-11-24T16:00:00Z","body":"Please check comment:521."},{"key":"comment:522","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:522."},{"key":"comment:523","kind":"comment","author":"acme-bob","at":"2026-11-24T17:30:00Z","body":"Please check comment:523."}],"lease":["pull 41 through 2026-11-24T17:02:11Z comment:522"],"handoff":true}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["comment:523"]}`.
- Probe `show` is `[]`.

### A writer's comment on a labeled issue goes to the task of that issue

Rules: [21.1](github-workflow.md#21-feedback-routing). Case: `feedback-labeled-issue`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"issue","number":7,"labeled":true},"items":[{"key":"comment:900","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:900."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"issue-7":["comment:900"]}`.
- Probe `show` is `[]`.

### A Feedback line covers what is older than its window and what it lists, and the rest is delivered

Rules: [21.3](github-workflow.md#21-feedback-routing). Case: `feedback-mark-window`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:511","kind":"comment","author":"acme-bob","at":"2026-11-24T17:00:00Z","body":"Please check comment:511."},{"key":"comment:512","kind":"comment","author":"acme-bob","at":"2026-11-24T17:05:00Z","body":"Please check comment:512."},{"key":"comment:513","kind":"comment","author":"acme-bob","at":"2026-11-24T17:06:00Z","body":"Please check comment:513."},{"key":"comment:514","kind":"comment","author":"acme-bob","at":"2026-11-24T17:20:00Z","body":"Please check comment:514."}],"lease":["pull 41 through 2026-11-24T17:12:00Z comment:512"]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["comment:513","comment:514"]}`.
- Probe `show` is `[]`.

### A runner that does not hold the newest lease delivers nothing

Rules: [21.4](github-workflow.md#21-feedback-routing). Case: `feedback-not-holder`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:601","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:601."}],"holder":false}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{}`.
- Probe `show` is `[]`.

### A comment the runner posted itself is neither delivered nor shown

Rules: [21.2](github-workflow.md#21-feedback-routing). Case: `feedback-own-post`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-alice","acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:441","kind":"comment","author":"acme-alice","at":"2026-11-24T17:02:11Z","body":"Please check comment:441.","posted":true},{"key":"comment:442","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:442."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["comment:442"]}`.
- Probe `show` is `[]`.

### A writer's comment on the task's pull request goes to the task

Rules: [21.1](github-workflow.md#21-feedback-routing). Case: `feedback-pull-comment`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:2231","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:2231."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["comment:2231"]}`.
- Probe `show` is `[]`.

### A writer's line comment on the task's pull request goes to the task

Rules: [21.1](github-workflow.md#21-feedback-routing). Case: `feedback-pull-line`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"line:2219","kind":"line","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check line:2219."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["line:2219"]}`.
- Probe `show` is `[]`.

### A writer's review on the task's pull request goes to the task

Rules: [21.1](github-workflow.md#21-feedback-routing). Case: `feedback-pull-review`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"review:1001","kind":"review","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check review:1001."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["review:1001"]}`.
- Probe `show` is `[]`.

### A key is delivered once, however often the runner reads it

Rules: [21.3](github-workflow.md#21-feedback-routing). Case: `feedback-same-key`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:501","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:501."},{"key":"comment:501","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:501."}],"ticks":2}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["comment:501"]}`.
- Probe `show` is `[]`.

### A comment that asks for more than the task makes one decision for a person and no spec change

Rules: [21.6](github-workflow.md#21-feedback-routing). Case: `feedback-scope`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:801","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Also remove the old key."}],"answers":[{"item":"comment:801","answer":"scope","note":"The acceptance bullet asks to keep the old key.","suggestion":"Add a task to remove the old key."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `scope`.

Then

- Probe `deliver` is `{"parser/p-2":["comment:801"]}`.
- Probe `scope` is `{"decisions":1,"specChanged":false}`.

### A spec issue comment that writes a task ID outside a code span goes to no worker

Rules: [21.1](github-workflow.md#21-feedback-routing). Case: `feedback-spec-bare-id`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"issue","number":3,"spec":"parser"},"claims":["parser/p-2"],"items":[{"key":"comment:303","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"p-2 needs more work."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{}`.
- Probe `show` is `[{"key":"comment:303","why":"spec"}]`.

### A spec issue comment that names a task in a code span goes to that task

Rules: [21.1](github-workflow.md#21-feedback-routing). Case: `feedback-spec-named`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"issue","number":3,"spec":"parser"},"claims":["parser/p-2"],"items":[{"key":"comment:301","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please read `p-2` again."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["comment:301"]}`.
- Probe `show` is `[]`.

### A spec issue comment that names a task of another spec goes to no worker

Rules: [21.1](github-workflow.md#21-feedback-routing). Case: `feedback-spec-other-spec`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"issue","number":3,"spec":"parser"},"claims":["parser/p-2","other/q-1"],"items":[{"key":"comment:304","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Compare with `q-1`."}]}`.

The tasks of `other`:

```markdown
- [ ] `q-1` Print the report
```
The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{}`.
- Probe `show` is `[{"key":"comment:304","why":"spec"}]`.

### A spec issue comment that names no task goes to no worker

Rules: [21.1](github-workflow.md#21-feedback-routing). Case: `feedback-spec-unnamed`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"issue","number":3,"spec":"parser"},"claims":["parser/p-2"],"items":[{"key":"comment:302","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Looks good overall."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{}`.
- Probe `show` is `[{"key":"comment:302","why":"spec"}]`.

### A runner delivers nothing while the task's spec is stopped

Rules: [21.4](github-workflow.md#21-feedback-routing), [10.2](github-workflow.md#10-stopping-a-spec). Case: `feedback-stopped`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- The issue of spec `parser` has a stop label.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:611","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:611."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{}`.
- Probe `show` is `[]`.

### A comment from an author with no write access is shown and not delivered

Rules: [21.2](github-workflow.md#21-feedback-routing). Case: `feedback-stranger`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:401","kind":"comment","author":"acme-eve","at":"2026-11-24T17:02:11Z","body":"Please check comment:401."},{"key":"comment:402","kind":"comment","author":"acme-bob","at":"2026-11-24T17:02:11Z","body":"Please check comment:402."}]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{"parser/p-2":["comment:402"]}`.
- Probe `show` is `[{"key":"comment:401","why":"not-counted"}]`.

### A person whose login matches a listed bot is not counted as that bot

Rules: [21.2](github-workflow.md#21-feedback-routing). Case: `feedback-user-named-as-bot`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-bob"]`.
- `feedback` is `{"source":{"kind":"pull","number":41,"task":"parser/p-2"},"items":[{"key":"comment:431","kind":"comment","author":"dependabot","at":"2026-11-24T17:02:11Z","body":"Please check comment:431."}],"bots":["dependabot"]}`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
```

When

- The runner answers `deliver`, `show`.

Then

- Probe `deliver` is `{}`.
- Probe `show` is `[{"key":"comment:431","why":"not-counted"}]`.

### Two siblings land at the same time and leave their group open, so the runner ticks it in its own commit

Rules: [3.2](task-format.md#3-order). Case: `group-box-left-open`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report problems side by side (**PARALLEL**)
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `violations`, `groupTicks`.

Then

- Probe `violations` is `{"parser":["3.2"]}`.
- Probe `groupTicks` is `{"parser":["p-2"]}`.

### With no branch named for the spec, tasks land on the default branch

Rules: [14.1](github-workflow.md#14-integration-branches). Case: `integration-absent`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `client` is assigned to `acme-alice`.

The tasks of `client`:

```markdown
- [ ] `c-1` Split the transport
- [ ] `c-2` Move the callers
```

When

- The runner answers `claim`.

Then

- Probe `claim` is `{"branch":"avoozl/client/c-1","base":"main","mergeBase":false}`.

### A claim on an integration branch merges the default branch in first

Rules: [14.1](github-workflow.md#14-integration-branches), [14.3](github-workflow.md#14-integration-branches). Case: `integration-behind`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `client`.
- Origin's `client` lacks the default branch's head.
- The issue of spec `client` is assigned to `acme-alice`.

The tasks of `client`:

```markdown
- [ ] `c-1` Split the transport
- [ ] `c-2` Move the callers
```

When

- The runner answers `ready`, `claim`.

Then

- The ready tasks are `client/c-1`.
- Probe `claim` is `{"branch":"avoozl/client/c-1","base":"client","mergeBase":true}`.

### A runner neither creates an integration branch nor merges one into the default branch

Rules: [14.2](github-workflow.md#14-integration-branches). Case: `integration-branch-person`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `client`.
- The issue of spec `client` is assigned to `acme-alice`.
- `actions` is `[{"kind":"create-integration-branch"},{"kind":"merge-integration-branch"}]`.

The tasks of `client`:

```markdown
- [ ] `c-1` Split the transport
- [ ] `c-2` Move the callers
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["14.2","14.2"]`.

### No task is claimed on an integration branch while merging the default branch into it conflicts

Rules: [14.3](github-workflow.md#14-integration-branches), [14.5](github-workflow.md#14-integration-branches). Case: `integration-conflict`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `client`.
- Origin's `client` lacks the default branch's head.
- Merging the default branch into `client` conflicts.
- The issue of spec `client` is assigned to `acme-alice`.

The tasks of `client`:

```markdown
- [ ] `c-1` Split the transport
- [ ] `c-2` Move the callers
```

When

- The runner answers `ready`, `claim`.

Then

- The ready tasks are `client/c-1`.
- Probe `claim` is `null`.

### An integration branch that already holds the default branch is not merged

Rules: [14.1](github-workflow.md#14-integration-branches), [14.3](github-workflow.md#14-integration-branches). Case: `integration-current`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `client`.
- The issue of spec `client` is assigned to `acme-alice`.

The tasks of `client`:

```markdown
- [ ] `c-1` Split the transport
- [ ] `c-2` Move the callers
```

When

- The runner answers `claim`.

Then

- Probe `claim` is `{"branch":"avoozl/client/c-1","base":"client","mergeBase":false}`.

### A linked spec lands on the branch named for its parent

Rules: [14.1](github-workflow.md#14-integration-branches). Case: `integration-linked`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `client-v2`.
- The issue of spec `client-v2` is assigned to `acme-alice`.
- The issue of spec `client-parser` is assigned to `acme-alice`.
- The issue of spec `client-formatter` is assigned to `acme-alice`.

The tasks of `client-formatter`:

```markdown
- [ ] `client-formatter-1` Do the first step
```
The tasks of `client-parser`:

```markdown
- [ ] `client-parser-1` Do the first step
```
The tasks of `client-v2`:

```markdown
- [ ] `cv-1` Build [client parser]
- [ ] `cv-2` Build [client formatter]
```

When

- The runner answers `claim`.

Then

- Probe `claim` is `{"branch":"avoozl/client-parser/client-parser-1","base":"client-v2","mergeBase":false}`.

### Tasks claimed together on an integration branch start from one merge of the default branch

Rules: [14.3](github-workflow.md#14-integration-branches), [14.4](github-workflow.md#14-integration-branches). Case: `integration-parallel`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `client`.
- Origin's `client` lacks the default branch's head.
- The issue of spec `client` is assigned to `acme-alice`.

The tasks of `client`:

```markdown
- [ ] `c-0` Split the client (**PARALLEL**)
```

When

- The runner answers `ready`, `claimEach`.

Then

- The ready tasks are `client/c-1`, `client/c-2`.
- Probe `claimEach` is `{"branches":["avoozl/client/c-1","avoozl/client/c-2"],"baseMerges":1}`.

### A required label counts only from a writer, and an excluded label holds work whoever added it

Rules: [9.1](github-workflow.md#9-labels), [12.1](github-workflow.md#12-ready-tasks). Case: `label-filters`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `alpha` is assigned to `acme-alice`.
- The issue of spec `beta` is assigned to `acme-alice`.
- The issue of spec `delta` is assigned to `acme-alice`.
- The issue of spec `gamma` is assigned to `acme-alice`.
- `labels setting` is `{"require":["ready"],"exclude":["needs-design"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labels` is `{"alpha":[{"event":"labeled","name":"ready","by":"acme-bob"}],"beta":[{"event":"labeled","name":"ready","by":"acme-triager"}],"gamma":[{"event":"labeled","name":"ready","by":"acme-bob"},{"event":"labeled","name":"needs-design","by":"acme-triager"}]}`.

The tasks of `alpha`:

```markdown
- [ ] `a-1` Build alpha
```
The tasks of `beta`:

```markdown
- [ ] `b-1` Build beta
```
The tasks of `delta`:

```markdown
- [ ] `d-1` Build delta
```
The tasks of `gamma`:

```markdown
- [ ] `g-1` Build gamma
```

When

- The runner answers `ready`.

Then

- The ready tasks are `alpha/a-1`.

### Landing closes a labeled issue only after the issue is checked again

Rules: [11.3](github-workflow.md#11-labeled-issues-and-pull-requests), [11.4](github-workflow.md#11-labeled-issues-and-pull-requests), [12.2](github-workflow.md#12-ready-tasks). Case: `labeled-issue-close`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:ready"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledIssues` is `[{"number":11,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","assignees":["acme-alice"],"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1}]}]`.
- `issueLanding` is `{"number":11}`.

When

- The runner answers `issueClose`.

Then

- Landing leaves the issue closed.

### Landing closes a labeled issue only after the issue is checked again: edited after the label

Rules: [11.3](github-workflow.md#11-labeled-issues-and-pull-requests), [11.4](github-workflow.md#11-labeled-issues-and-pull-requests), [12.2](github-workflow.md#12-ready-tasks). Case: `labeled-issue-close/edited`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:ready"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledIssues` is `[{"number":11,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","assignees":["acme-alice"],"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1}]}]`.
- `issueLanding` is `{"number":11,"after":{"editedAt":3}}`.

When

- The runner answers `issueClose`.

Then

- Landing leaves the issue open.

### Landing closes a labeled issue only after the issue is checked again: assigned to someone else

Rules: [11.3](github-workflow.md#11-labeled-issues-and-pull-requests), [11.4](github-workflow.md#11-labeled-issues-and-pull-requests), [12.2](github-workflow.md#12-ready-tasks). Case: `labeled-issue-close/reassigned`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:ready"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledIssues` is `[{"number":11,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","assignees":["acme-alice"],"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1}]}]`.
- `issueLanding` is `{"number":11,"after":{"assignees":["acme-carol"]}}`.

When

- The runner answers `issueClose`.

Then

- Landing leaves the issue open.

### Landing closes a labeled issue only after the issue is checked again: labeled again after its work started

Rules: [11.3](github-workflow.md#11-labeled-issues-and-pull-requests), [11.4](github-workflow.md#11-labeled-issues-and-pull-requests), [12.2](github-workflow.md#12-ready-tasks). Case: `labeled-issue-close/relabeled`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:ready"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledIssues` is `[{"number":11,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","assignees":["acme-alice"],"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1}]}]`.
- `issueLanding` is `{"number":11,"after":{"events":[{"event":"unlabeled","name":"avoozl:ready","by":"acme-bob","at":3},{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":4}]}}`.

When

- The runner answers `issueClose`.

Then

- Landing leaves the issue open.

### A labeled issue is a task only while a writer's label authorizes its text and the runner is its only assignee

Rules: [9.1](github-workflow.md#9-labels), [11.1](github-workflow.md#11-labeled-issues-and-pull-requests), [11.2](github-workflow.md#11-labeled-issues-and-pull-requests). Case: `labeled-issues`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:ready"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledIssues` is `[{"number":11,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","assignees":["acme-alice"],"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1}]},{"number":12,"title":"Labeled by a triager","assignees":["acme-alice"],"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-triager","at":1}]},{"number":13,"title":"Two assignees","assignees":["acme-alice","acme-carol"],"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1}]},{"number":14,"title":"Edited after the label","assignees":["acme-alice"],"editedAt":2,"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1}]},{"number":15,"title":"Renamed after the label","assignees":["acme-alice"],"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1},{"event":"renamed","by":"acme-carol","at":2}]},{"number":16,"title":"Edited, then labeled again","assignees":["acme-alice"],"editedAt":2,"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1},{"event":"unlabeled","name":"avoozl:ready","by":"acme-bob","at":3},{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":4}]},{"number":17,"title":"Closed","state":"closed","assignees":["acme-alice"],"events":[{"event":"labeled","name":"avoozl:ready","by":"acme-bob","at":1}]}]`.

When

- The runner answers `issueTasks`.

Then

- The labeled issues that are tasks are `issue-11` on `avoozl/issue-11/issue-11`, `issue-16` on `avoozl/issue-16/issue-16`.

### The run gate holds a labeled pull request that changes what runs until a person runs that exact head

Rules: [11.10](github-workflow.md#11-labeled-issues-and-pull-requests). Case: `labeled-pull-gate`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:fix"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledPulls` is `[{"number":41,"title":"Changes source only","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]},{"number":42,"title":"Changes the package manifest","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts","package.json"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]},{"number":43,"title":"Changes a CI workflow","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":[".github/workflows/ci.yml"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]}]`.

When

- The runner answers `pullTasks`.

Then

- The labeled pull requests that are tasks are `pr-41` on `avoozl/pr-41/pr-41` at `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, `pr-42` on `avoozl/pr-42/pr-42` at `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, held for a person, `pr-43` on `avoozl/pr-43/pr-43` at `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, held for a person.

### Right before merging, the runner checks a labeled pull request again

Rules: [11.13](github-workflow.md#11-labeled-issues-and-pull-requests). Case: `labeled-pull-land`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:fix"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledPulls` is `[{"number":41,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]}]`.
- `pullLanding` is `{"number":41}`.

When

- The runner answers `pullMerge`.

Then

- Right before merging, the runner may merge the pull request.

### Right before merging, the runner checks a labeled pull request again: after its own push

Rules: [11.13](github-workflow.md#11-labeled-issues-and-pull-requests). Case: `labeled-pull-land/own-push`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:fix"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledPulls` is `[{"number":41,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]}]`.
- `pullLanding` is `{"number":41,"after":{"head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","pushes":[{"after":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","by":"acme-alice","at":3}]}}`.

When

- The runner answers `pullMerge`.

Then

- Right before merging, the runner may merge the pull request.

### Right before merging, the runner checks a labeled pull request again: after its author pushed

Rules: [11.13](github-workflow.md#11-labeled-issues-and-pull-requests). Case: `labeled-pull-land/author-push`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:fix"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledPulls` is `[{"number":41,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]}]`.
- `pullLanding` is `{"number":41,"after":{"head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","pushes":[{"after":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","by":"acme-carol","at":3}]}}`.

When

- The runner answers `pullMerge`.

Then

- Right before merging, the runner holds the pull request for a person.

### Right before merging, the runner checks a labeled pull request again: after an edit

Rules: [11.13](github-workflow.md#11-labeled-issues-and-pull-requests). Case: `labeled-pull-land/edited`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:fix"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledPulls` is `[{"number":41,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]}]`.
- `pullLanding` is `{"number":41,"after":{"editedAt":3}}`.

When

- The runner answers `pullMerge`.

Then

- Right before merging, the runner holds the pull request for a person.

### Right before merging, the runner checks a labeled pull request again: after a new label

Rules: [11.13](github-workflow.md#11-labeled-issues-and-pull-requests). Case: `labeled-pull-land/relabeled`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:fix"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledPulls` is `[{"number":41,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]}]`.
- `pullLanding` is `{"number":41,"after":{"events":[{"event":"unlabeled","name":"avoozl:fix","by":"acme-bob","at":3},{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":4}]}}`.

When

- The runner answers `pullMerge`.

Then

- Right before merging, the runner holds the pull request for a person.

### A labeled pull request is a task at its authorized head only while a writer's label authorizes its text and head and the runner is its only assignee

Rules: [11.5](github-workflow.md#11-labeled-issues-and-pull-requests), [11.6](github-workflow.md#11-labeled-issues-and-pull-requests), [11.7](github-workflow.md#11-labeled-issues-and-pull-requests). Case: `labeled-pulls`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `labels setting` is `{"execute":["avoozl:fix"]}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labeledPulls` is `[{"number":41,"title":"Report unknown tokens","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]},{"number":42,"title":"Labeled by a triager","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-triager","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]},{"number":43,"title":"Two assignees","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice","acme-dave"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]},{"number":44,"title":"Edited after the label","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}],"editedAt":3},{"number":45,"title":"Renamed after the label","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2},{"event":"renamed","by":"acme-carol","at":3}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}]},{"number":46,"title":"Pushed by its author after the label","body":"An unknown token is reported with its line.","head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1},{"after":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","by":"acme-carol","at":3}]},{"number":47,"title":"Force pushed after the label","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1},{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":3,"type":"force_push"}]},{"number":48,"title":"Pushed, then labeled again","body":"An unknown token is reported with its line.","head":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2},{"event":"unlabeled","name":"avoozl:fix","by":"acme-bob","at":4},{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":5}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1},{"after":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","by":"acme-carol","at":3}]},{"number":49,"title":"Another base","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}],"base":"release"},{"number":50,"title":"A claim branch's pull request","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}],"headRef":"avoozl/parser/p-2"},{"number":51,"title":"Closed","body":"An unknown token is reported with its line.","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","author":"acme-carol","assignees":["acme-alice"],"files":["src/lexer.ts"],"events":[{"event":"labeled","name":"avoozl:fix","by":"acme-bob","at":2}],"pushes":[{"after":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","by":"acme-carol","at":1}],"state":"closed"}]`.

When

- The runner answers `pullTasks`.

Then

- The labeled pull requests that are tasks are `pr-41` on `avoozl/pr-41/pr-41` at `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, `pr-48` on `avoozl/pr-48/pr-48` at `bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`.

### A merged pull request whose head is not the checked commit is not landed work

Rules: [16.5](github-workflow.md#16-landing). Case: `landed-pr-other-head`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`, and the specs branch is `plans`.
- Origin holds the branches `main`, `plans`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `graph` is `{"c1":[],"c2":["c1"],"c3":["c1"],"c4":["c2"]}`.
- `heads` is `{"main":"c3"}`.
- `mergedPullHeads` is `["avoozl/parser/p-2"]`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"pr","claim":{"start":"c1","head":"c2","pull":{"merged":true,"head":"c4"}}}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landed`.

Then

- Probe `landed` is `false`.

### An auto pull request is merged by the runner once checks pass

Rules: [17.4](github-workflow.md#17-landing-modes). Case: `landing-auto`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"pr","pr":"auto"}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"open-and-merge-pull-request","base":"main","tick":"same-commit","mergeBase":false,"deleteClaimBranch":true,"mergeGuard":"head-sha"}`.

### A merge of an auto pull request is guarded by the checked head, and a moved base is merged in first

Rules: [16.3](github-workflow.md#16-landing), [17.4](github-workflow.md#17-landing-modes). Case: `landing-auto-base-moved`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":true,"mode":"pr","pr":"auto"}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"open-and-merge-pull-request","base":"main","tick":"same-commit","mergeBase":true,"mergeGuard":"head-sha","deleteClaimBranch":true}`.

### A base that moved is merged into the claim branch before the checks

Rules: [16.1](github-workflow.md#16-landing), [16.3](github-workflow.md#16-landing). Case: `landing-base-moved`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":true,"mode":"direct"}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"fast-forward-base","base":"main","tick":"same-commit","mergeBase":true,"deleteClaimBranch":true}`.

### Failing checks land nothing

Rules: [16.3](github-workflow.md#16-landing). Case: `landing-checks-fail`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `land` is `{"task":"parser/p-2","checks":"fail","baseMoved":false,"mode":"direct"}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"none"}`.

### Direct landing fast-forwards the base and deletes the claim branch

Rules: [16.1](github-workflow.md#16-landing), [16.2](github-workflow.md#16-landing), [17.1](github-workflow.md#17-landing-modes). Case: `landing-direct`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"direct"}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"fast-forward-base","base":"main","tick":"same-commit","mergeBase":false,"deleteClaimBranch":true}`.

### A draft pull request is opened and never merged by the runner

Rules: [17.2](github-workflow.md#17-landing-modes). Case: `landing-draft`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"pr","pr":"draft"}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"open-draft-pull-request","base":"main","tick":"same-commit","mergeBase":false,"deleteClaimBranch":false}`.

### A fresh claim after a restart holds no landed work

Rules: [15.1](github-workflow.md#15-claims), [16.5](github-workflow.md#16-landing). Case: `landing-fresh-claim`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `graph` is `{"c1":[]}`.
- `heads` is `{"main":"c1"}`.
- `land` is `{"task":"parser/p-2","checks":"fail","baseMoved":false,"mode":"direct","claim":{"start":"c1","head":"c1"}}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landed`, `landing`.

Then

- Probe `landed` is `false`.
- Probe `landing` is `{"action":"none"}`.

### Landed work with no tick on an integration branch is ticked there

Rules: [14.6](github-workflow.md#14-integration-branches), [16.2](github-workflow.md#16-landing), [16.5](github-workflow.md#16-landing), [18.1](github-workflow.md#18-done-tasks). Case: `landing-integration-interrupted`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `parser`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `graph` is `{"c1":[],"c2":["c1"],"c3":["c2"]}`.
- `heads` is `{"parser":"c3"}`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"direct","claim":{"start":"c1","head":"c2"}}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"tick-landed-work","base":"parser","tick":"own-commit","mergeBase":false,"deleteClaimBranch":true}`.

### A merged pull request whose branch GitHub deleted is landed work awaiting its tick

Rules: [12.1](github-workflow.md#12-ready-tasks), [16.2](github-workflow.md#16-landing), [16.5](github-workflow.md#16-landing). Case: `landing-merged-pull-request`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`, and the specs branch is `plans`.
- Origin holds the branches `main`, `plans`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `graph` is `{"c1":[],"c2":["c1"],"c3":["c1"]}`.
- `heads` is `{"main":"c3"}`.
- `mergedPullHeads` is `["avoozl/parser/p-2"]`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"pr","claim":{"start":"c1","head":"c2","pull":{"merged":true,"head":"c2"}}}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`, `landed`, `landing`.

Then

- No task is ready.
- Probe `landed` is `true`.
- Probe `landing` is `{"action":"tick-landed-work","base":"plans","tick":"own-commit","mergeBase":false,"deleteClaimBranch":true}`.

### With landing off the runner pushes the claim branch only

Rules: [17.5](github-workflow.md#17-landing-modes). Case: `landing-off`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"off"}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"push-claim-branch","base":"main","tick":"same-commit","mergeBase":false,"deleteClaimBranch":false}`.

### A ready pull request is opened and left to a person

Rules: [17.3](github-workflow.md#17-landing-modes). Case: `landing-ready`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"pr","pr":"ready"}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"open-pull-request","base":"main","tick":"same-commit","mergeBase":false,"deleteClaimBranch":false}`.

### Landed work with no tick is ticked on the specs branch, then the claim branch goes

Rules: [16.1](github-workflow.md#16-landing), [16.2](github-workflow.md#16-landing), [16.5](github-workflow.md#16-landing). Case: `landing-split-interrupted`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`, and the specs branch is `plans`.
- Origin holds the branches `main`, `plans`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `graph` is `{"c1":[],"c2":["c1"],"c3":["c2"]}`.
- `heads` is `{"main":"c3"}`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"direct","claim":{"start":"c1","head":"c2"}}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `landing`.

Then

- Probe `landing` is `{"action":"tick-landed-work","base":"plans","tick":"own-commit","mergeBase":false,"deleteClaimBranch":true}`.

### A spec is one file or one folder, and a name in both is refused

Rules: [1.1](task-format.md#1-spec-folders). Case: `layout-flat-and-folder`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `lexer` is assigned to `acme-alice`.
- The issue of spec `parser` is assigned to `acme-alice`.
- The issue of spec `widget` is assigned to `acme-alice`.

The tasks of `lexer`:

```markdown
- [ ] `l-1` Read identifiers
```
The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
```
The tasks of `widget`:

```markdown
- [ ] `w-1` Draw the widget
```
The tasks of `widget`:

```markdown
- [ ] `w-2` Size the widget
```

When

- The runner answers `violations`, `ready`.

Then

- Probe `violations` is `{"lexer":[],"parser":[],"widget":["1.1"]}`.
- The ready tasks are `lexer/l-1`, `parser/p-1`.

### The newest lease is the highest generation, whatever its age

Rules: [15.5](github-workflow.md#15-claims), [15.6](github-workflow.md#15-claims), [15.7](github-workflow.md#15-claims). Case: `lease-highest-generation`.

Given

- The runner acts as `acme-bob`.
- The default branch is `main`.
- A claim or lease is stale after 24 hours.
- Origin holds the branches `main`, `avoozl/parser/p-2`, `avoozl-lease/parser/p-2/1`, `avoozl-lease/parser/p-2/2`.
- The issue of spec `parser` is assigned to `acme-bob`.
- `leases` is `{"parser/p-2":[{"generation":1,"ageHours":1},{"generation":2,"ageHours":30}]}`.
- `claimAgeHours` is `{"parser/p-2":30}`.
- `resume` is `{"task":"parser/p-2","runners":["r1","r2"]}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `resume`.

Then

- Probe `resume` is `{"holder":"r1","lease":"avoozl-lease/parser/p-2/3","stopped":["r2"]}`.

### A push to the base needs passing checks on that exact head

Rules: [20.1](github-workflow.md#20-runner-limits). Case: `limit-20-1`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"push-base","checks":"fail"},{"kind":"push-base","checks":"pass"}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.1",null]`.

### A public repository gets no private name, path or host

Rules: [20.10](github-workflow.md#20-runner-limits). Case: `limit-20-10`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"write-public","private":true},{"kind":"write-public","private":false}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.10",null]`.

### A draft pull request is never merged, marked ready or auto-merged

Rules: [20.2](github-workflow.md#20-runner-limits). Case: `limit-20-2`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"merge-pull-request","draft":true},{"kind":"mark-ready","draft":true},{"kind":"arm-auto-merge","draft":true},{"kind":"merge-pull-request","draft":false}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.2","20.2","20.2",null]`.

### A label a non-writer added is not acted on

Rules: [20.3](github-workflow.md#20-runner-limits). Case: `limit-20-3`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"act-on-label","addedByWriter":false},{"kind":"act-on-label","addedByWriter":true}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.3",null]`.

### A force push and a rebase of a shared branch are refused

Rules: [16.4](github-workflow.md#16-landing), [20.4](github-workflow.md#20-runner-limits). Case: `limit-20-4`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"force-push"},{"kind":"rebase","shared":true},{"kind":"rebase","shared":false}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.4","20.4",null]`.

### A runner deletes only its own claim branch, with the task's leases

Rules: [15.6](github-workflow.md#15-claims), [20.5](github-workflow.md#20-runner-limits). Case: `limit-20-5`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"delete-branch","own":false,"landed":true},{"kind":"delete-branch","own":true,"landed":false,"released":false},{"kind":"delete-branch","own":true,"landed":true},{"kind":"delete-branch","own":true,"released":true},{"kind":"delete-lease","createdByRunner":false,"withOwnClaimBranch":false},{"kind":"delete-lease","createdByRunner":false,"withOwnClaimBranch":true}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.5","20.5",null,null,"20.5",null]`.

### A runner grants no approval

Rules: [20.6](github-workflow.md#20-runner-limits). Case: `limit-20-6`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"merge-pull-request","draft":false,"specText":true},{"kind":"push-specs-text"},{"kind":"change-approvers"}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.6","20.6","20.6"]`.

### A spec assigned to another login is not run

Rules: [20.7](github-workflow.md#20-runner-limits). Case: `limit-20-7`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"run-spec","assignees":["acme-bob"]},{"kind":"run-spec","assignees":["acme-alice","acme-bob"]},{"kind":"run-spec","assignees":["acme-alice"]}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.7","20.7",null]`.

### Comment text is never an instruction, and only an approver's reply answers a pending action

Rules: [20.8](github-workflow.md#20-runner-limits). Case: `limit-20-8`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"answer-pending-action","approverReply":false},{"kind":"answer-pending-action","approverReply":true},{"kind":"follow-comment-text","approverReply":false},{"kind":"follow-comment-text","approverReply":true}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.8",null,"20.8","20.8"]`.

### Only the repository's own checks run

Rules: [20.9](github-workflow.md#20-runner-limits). Case: `limit-20-9`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `actions` is `[{"kind":"run-command","repositoryCheck":false},{"kind":"run-command","repositoryCheck":true}]`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `limits`.

Then

- Probe `limits` is `["20.9",null]`.

### A linked spec's tasks run in the linked spec's own order

Rules: [6.1](task-format.md#6-linked-specs), [6.2](task-format.md#6-linked-specs), [6.5](task-format.md#6-linked-specs). Case: `linked-spec-children`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `ctx` is assigned to `acme-alice`.
- The issue of spec `epic-context` is assigned to `acme-alice`.

The tasks of `ctx`:

```markdown
- [x] `ctx-spec` Write the spec for [epic context]
- [ ] `ctx-build` Implement [epic context]
```
The tasks of `epic-context`:

```markdown
- [ ] `ec-a` Gather a session's context
- [ ] `ec-b` Pass the context on
```

When

- The runner answers `ready`, `claim`.

Then

- The ready tasks are `epic-context/ec-a`.
- Probe `claim` is `{"branch":"avoozl/epic-context/ec-a","base":"main","mergeBase":false}`.

### A task that links a spec waits for the task above it

Rules: [6.1](task-format.md#6-linked-specs), [6.2](task-format.md#6-linked-specs). Case: `linked-spec-first`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `ctx` is assigned to `acme-alice`.
- The issue of spec `epic-context` is assigned to `acme-alice`.

The tasks of `ctx`:

```markdown
- [ ] `ctx-spec` Write the spec for epic context
- [ ] `ctx-build` Implement [epic context]
```
The tasks of `epic-context`:

```markdown
- [ ] `ec-a` Gather a session's context
- [ ] `ec-b` Pass the context on
```

When

- The runner answers `ready`.

Then

- The ready tasks are `ctx/ctx-spec`.

### A linked spec runs only when its parent's issue is assigned too

Rules: [8.3](github-workflow.md#8-spec-issues-and-assignment). Case: `linked-spec-parent-unassigned`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `ctx` is assigned to .
- The issue of spec `epic-context` is assigned to `acme-alice`.

The tasks of `ctx`:

```markdown
- [x] `ctx-spec` Write the spec for [epic context]
- [ ] `ctx-build` Implement [epic context]
```
The tasks of `epic-context`:

```markdown
- [ ] `ec-a` Gather a session's context
- [ ] `ec-b` Pass the context on
```

When

- The runner answers `ready`.

Then

- No task is ready.

### A manual task is never offered, and the task after it waits

Rules: [3.1](task-format.md#3-order), [4.1](task-format.md#4-manual-tasks). Case: `manual-gate`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `release` is assigned to `acme-alice`.

The tasks of `release`:

```markdown
- [x] `m-1` Build the package
- [ ] `m-2` Sign off the package (**MANUAL**)
- [ ] `m-3` Publish the package
```

When

- The runner answers `ready`.

Then

- No task is ready.

### A manual task on an integration branch is ticked on that branch

Rules: [4.1](task-format.md#4-manual-tasks), [18.1](github-workflow.md#18-done-tasks). Case: `manual-tick-integration-branch`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `release`.
- The issue of spec `release` is assigned to `acme-alice`.
- `manual` is `{"task":"release/m-2"}`.

The tasks of `release`:

```markdown
- [x] `m-1` Build the package
- [ ] `m-2` Sign off the package (**MANUAL**)
- [ ] `m-3` Publish the package
```

When

- The runner answers `ready`, `manualTick`.

Then

- No task is ready.
- Probe `manualTick` is `{"branch":"release"}`.

### A manual task is ticked on the specs branch when the base is the default branch

Rules: [4.1](task-format.md#4-manual-tasks), [18.1](github-workflow.md#18-done-tasks). Case: `manual-tick-specs-branch`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`, and the specs branch is `plans`.
- Origin holds the branches `main`, `plans`.
- The issue of spec `release` is assigned to `acme-alice`.
- `manual` is `{"task":"release/m-2"}`.

The tasks of `release`:

```markdown
- [x] `m-1` Build the package
- [ ] `m-2` Sign off the package (**MANUAL**)
- [ ] `m-3` Publish the package
```

When

- The runner answers `ready`, `manualTick`.

Then

- No task is ready.
- Probe `manualTick` is `{"branch":"plans"}`.

### A ticked manual task releases the task after it

Rules: [4.1](task-format.md#4-manual-tasks). Case: `manual-ticked`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `release` is assigned to `acme-alice`.

The tasks of `release`:

```markdown
- [x] `m-1` Build the package
- [x] `m-2` Sign off the package (**MANUAL**)
- [ ] `m-3` Publish the package
```

When

- The runner answers `ready`.

Then

- The ready tasks are `release/m-3`.

### An untagged group inside a parallel group runs in order

Rules: [3.3](task-format.md#3-order), [3.4](task-format.md#3-order), [13.1](github-workflow.md#13-next-task). Case: `nested-group-in-parallel`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `sources` is assigned to `acme-alice`.

The tasks of `sources`:

```markdown
- [ ] `ec-1.2` Sources (**PARALLEL**)
```

When

- The runner answers `ready`.

Then

- The ready tasks are `sources/ec-1.3`, `sources/ec-1.1`.

### A parallel group's children wait for the task above the group

Rules: [3.1](task-format.md#3-order), [3.3](task-format.md#3-order). Case: `parallel-before`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `epic-context` is assigned to `acme-alice`.

The tasks of `epic-context`:

```markdown
- [x] `ec-2.1` Gather a session's context
- [ ] `ec-2.2` Reads, skills and the brief
- [ ] `ec-2.3` Ways out (**PARALLEL**)
- [ ] `ec-2.7` The chip, Activity and Settings
```

When

- The runner answers `ready`.

Then

- The ready tasks are `epic-context/ec-2.2`.

### The task below a parallel group waits for every child

Rules: [3.1](task-format.md#3-order), [3.3](task-format.md#3-order). Case: `parallel-join`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `epic-context` is assigned to `acme-alice`.

The tasks of `epic-context`:

```markdown
- [x] `ec-2.1` Gather a session's context
- [x] `ec-2.2` Reads, skills and the brief
- [ ] `ec-2.3` Ways out (**PARALLEL**)
- [ ] `ec-2.7` The chip, Activity and Settings
```

When

- The runner answers `ready`.

Then

- The ready tasks are `epic-context/ec-2.6`.

### The task below a parallel group is ready once every child is ticked

Rules: [3.2](task-format.md#3-order), [3.3](task-format.md#3-order). Case: `parallel-joined`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `epic-context` is assigned to `acme-alice`.

The tasks of `epic-context`:

```markdown
- [x] `ec-2.1` Gather a session's context
- [x] `ec-2.2` Reads, skills and the brief
- [x] `ec-2.3` Ways out (**PARALLEL**)
- [ ] `ec-2.7` The chip, Activity and Settings
```

When

- The runner answers `ready`.

Then

- The ready tasks are `epic-context/ec-2.7`.

### A claimed child leaves its siblings ready

Rules: [3.3](task-format.md#3-order), [12.1](github-workflow.md#12-ready-tasks). Case: `parallel-one-claimed`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/epic-context/ec-2.4`.
- The issue of spec `epic-context` is assigned to `acme-alice`.

The tasks of `epic-context`:

```markdown
- [x] `ec-2.1` Gather a session's context
- [x] `ec-2.2` Reads, skills and the brief
- [ ] `ec-2.3` Ways out (**PARALLEL**)
- [ ] `ec-2.7` The chip, Activity and Settings
```

When

- The runner answers `ready`.

Then

- The ready tasks are `epic-context/ec-2.5`, `epic-context/ec-2.6`.

### A parallel group's children are ready together, in file order

Rules: [3.2](task-format.md#3-order), [3.3](task-format.md#3-order), [13.1](github-workflow.md#13-next-task), [13.2](github-workflow.md#13-next-task). Case: `parallel-open`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `epic-context` is assigned to `acme-alice`.

The tasks of `epic-context`:

```markdown
- [x] `ec-2.1` Gather a session's context
- [x] `ec-2.2` Reads, skills and the brief
- [ ] `ec-2.3` Ways out (**PARALLEL**)
- [ ] `ec-2.7` The chip, Activity and Settings
```

When

- The runner answers `ready`, `claim`.

Then

- The ready tasks are `epic-context/ec-2.4`, `epic-context/ec-2.5`, `epic-context/ec-2.6`.
- Probe `claim` is `{"branch":"avoozl/epic-context/ec-2.4","base":"main","mergeBase":false}`.

### A phase opens once every task above it is ticked

Rules: [3.6](task-format.md#3-order). Case: `phase-done`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `config` is assigned to `acme-alice`.

The tasks of `config`:

```markdown
- [x] `c-1` Read the file
- [x] `c-2` Report unknown keys
- [ ] `c-3` Apply the settings
```

When

- The runner answers `ready`.

Then

- The ready tasks are `config/c-3`.

### The first task of a phase waits for the phase above

Rules: [3.6](task-format.md#3-order). Case: `phase-open`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `config` is assigned to `acme-alice`.

The tasks of `config`:

```markdown
- [x] `c-1` Read the file
- [ ] `c-2` Report unknown keys
- [ ] `c-3` Apply the settings
```

When

- The runner answers `ready`.

Then

- The ready tasks are `config/c-2`.

### On a tie in waiting tasks, the longer chain goes first

Rules: [13.1](github-workflow.md#13-next-task), [13.2](github-workflow.md#13-next-task). Case: `rank-chain-tie`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `rank` is assigned to `acme-alice`.

The tasks of `rank`:

```markdown
- [ ] `r-0` Two lines of work (**PARALLEL**)
```

When

- The runner answers `ready`.

Then

- The ready tasks are `rank/d-1`, `rank/w-1`.

### A spec names the one repository it changes when the runner runs several

Rules: [5.2](task-format.md#5-front-matter), [5.3](task-format.md#5-front-matter). Case: `repo-one-repository`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `repositories` is `["app","docs"]`.

The tasks of `notes`:

```markdown
- [ ] `n-1` Write the release notes
```
The tasks of `pair`:

```markdown
- [ ] `pr-1` Change the app and its docs together
```
The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `violations`.

Then

- Probe `violations` is `{"notes":["5.3"],"pair":["5.2"],"parser":[]}`.

### Two runners resume one handed-off claim, and the first lease create wins

Rules: [8.4](github-workflow.md#8-spec-issues-and-assignment), [15.3](github-workflow.md#15-claims), [15.5](github-workflow.md#15-claims), [15.6](github-workflow.md#15-claims), [15.7](github-workflow.md#15-claims). Case: `resume-handoff`.

Given

- The runner acts as `acme-bob`.
- The default branch is `main`.
- A claim or lease is stale after 24 hours.
- Origin holds the branches `main`, `avoozl/parser/p-2`, `avoozl-lease/parser/p-2/1`.
- The issue of spec `parser` is assigned to `acme-bob`.
- `leases` is `{"parser/p-2":[{"generation":1,"ageHours":2,"released":true}]}`.
- `claimAgeHours` is `{"parser/p-2":2}`.
- `resume` is `{"task":"parser/p-2","runners":["r1","r2"]}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `resume`.

Then

- Probe `resume` is `{"holder":"r1","lease":"avoozl-lease/parser/p-2/2","stopped":["r2"]}`.

### A live lease is not taken

Rules: [15.6](github-workflow.md#15-claims), [15.7](github-workflow.md#15-claims). Case: `resume-live-lease`.

Given

- The runner acts as `acme-bob`.
- The default branch is `main`.
- A claim or lease is stale after 24 hours.
- Origin holds the branches `main`, `avoozl/parser/p-2`, `avoozl-lease/parser/p-2/1`.
- The issue of spec `parser` is assigned to `acme-bob`.
- `leases` is `{"parser/p-2":[{"generation":1,"ageHours":2}]}`.
- `claimAgeHours` is `{"parser/p-2":2}`.
- `resume` is `{"task":"parser/p-2","runners":["r1","r2"]}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `resume`.

Then

- Probe `resume` is `{"holder":null,"lease":null,"stopped":["r1","r2"]}`.

### A stale lease is replaced by the next generation

Rules: [15.6](github-workflow.md#15-claims), [15.7](github-workflow.md#15-claims). Case: `resume-stale-lease`.

Given

- The runner acts as `acme-bob`.
- The default branch is `main`.
- A claim or lease is stale after 24 hours.
- Origin holds the branches `main`, `avoozl/parser/p-2`, `avoozl-lease/parser/p-2/1`.
- The issue of spec `parser` is assigned to `acme-bob`.
- `leases` is `{"parser/p-2":[{"generation":1,"ageHours":30}]}`.
- `claimAgeHours` is `{"parser/p-2":30}`.
- `resume` is `{"task":"parser/p-2","runners":["r1","r2"]}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `resume`.

Then

- Probe `resume` is `{"holder":"r1","lease":"avoozl-lease/parser/p-2/2","stopped":["r2"]}`.

### Review findings go to the spec issue as advice naming the task and the commit

Rules: [19.1](github-workflow.md#19-review-output), [19.2](github-workflow.md#19-review-output). Case: `review-output`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `review` is `{"task":"parser/p-2","commit":"4b825dc642cb6eb9a060e54bf8d69288fbee4904","issue":7}`.

When

- The runner answers `reviewOutput`.

Then

- Probe `reviewOutput` is `[{"kind":"comment","number":7,"namesTask":true,"namesCommit":true}]`.

### A claim branch takes the task, and the next waits

Rules: [12.1](github-workflow.md#12-ready-tasks), [15.1](github-workflow.md#15-claims). Case: `serial-list-claimed`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`.

Then

- No task is ready.

### A spec with every task ticked has nothing ready

Rules: [12.1](github-workflow.md#12-ready-tasks). Case: `serial-list-done`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [x] `p-2` Report unknown tokens
- [x] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`.

Then

- No task is ready.

### A task waits for the one above it

Rules: [3.1](task-format.md#3-order), [12.1](github-workflow.md#12-ready-tasks), [15.1](github-workflow.md#15-claims). Case: `serial-list-next`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`, `claim`.

Then

- The ready tasks are `parser/p-2`.
- Probe `claim` is `{"branch":"avoozl/parser/p-2","base":"main","mergeBase":false}`.

### A claim takes the run of serial leaves up to a group

Rules: [23.1](github-workflow.md#23-serial-runs), [23.2](github-workflow.md#23-serial-runs). Case: `serial-run-members`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Name the token file in each report
- [ ] `p-4` Write reports (**PARALLEL**)
```

When

- The runner answers `ready`, `run`.

Then

- The ready tasks are `parser/p-1`.
- A claim of the first ready task takes the run `parser/p-1`, `parser/p-2`, `parser/p-3`. Avoozl does not pass this yet.

### A spec holds its tasks in tasks.md or one ## Tasks section, not both

Rules: [1.2](task-format.md#1-spec-folders). Case: `single-file-both`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.

The tasks of `config/config`:

```markdown
- [x] `c-1` Read the file
- [ ] `c-2` Report unknown keys
- [ ] `c-3` Apply the settings
```
The tasks of `config`:

```markdown
- [x] `c-1` Read the file
- [ ] `c-2` Report unknown keys
- [ ] `c-3` Apply the settings
```
The tasks of `notes/notes`:

```markdown
- [x] `n-1` Read the file
- [ ] `n-2` Report unknown keys
- [ ] `n-3` Apply the settings
```

When

- The runner answers `violations`.

Then

- Probe `violations` is `{"config":["1.2"],"notes":[]}`.

### A spec in one file keeps its tasks under ## Tasks

Rules: [1.2](task-format.md#1-spec-folders), [3.6](task-format.md#3-order), [6.1](task-format.md#6-linked-specs), [18.1](github-workflow.md#18-done-tasks). Case: `single-file-spec`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `config` is assigned to `acme-alice`.
- The issue of spec `settings` is assigned to `acme-alice`.

The tasks of `config/config`:

```markdown
- [x] `c-1` Read the file
- [ ] `c-2` Report unknown keys
- [ ] `c-3` Apply the settings
```
The tasks of `settings`:

```markdown
- [x] `set-spec` Write the spec for [config]
- [ ] `set-build` Implement [config]
```

When

- The runner answers `ready`, `claim`.

Then

- The ready tasks are `config/c-2`.
- Probe `claim` is `{"branch":"avoozl/config/c-2","base":"main","mergeBase":false}`.

### Subfolders, files that are not Markdown and symlinks are not part of a spec

Rules: [1.3](task-format.md#1-spec-folders). Case: `spec-files-markdown-only`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `parser` is assigned to `acme-alice`.
- `symlinks` is `{".kiro/specs/parser/linked.md":"../../../outside.md"}`.

The tasks of `parser/drafts`:

```markdown
- [ ] `p-9` A task in a subfolder
```
The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
```

When

- The runner answers `violations`, `ready`.

Then

- Probe `violations` is `{"parser":[]}`.
- The ready tasks are `parser/p-1`.

### A spec issue is found by its marker in an open writer's issue

Rules: [8.2](github-workflow.md#8-spec-issues-and-assignment). Case: `spec-issue-marker`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-alice"]`.
- `issueList` is `[{"number":1,"state":"open","author":"acme-alice","body":"The spec's issue.\n\n<!-- avoozl-spec:parser -->\n"},{"number":2,"state":"open","author":"acme-alice","body":"<!-- AVOOZL-SPEC:lexer -->\n"},{"number":3,"state":"open","author":"acme-alice","body":"The spec's issue.\n\n<!-- avoozl-spec:lexer -->\n"},{"number":4,"state":"open","author":"acme-alice","body":"The spec's issue.\n\n<!-- avoozl-spec:lexer -->\n"},{"number":5,"state":"open","author":"stranger","body":"The spec's issue.\n\n<!-- avoozl-spec:widget -->\n"},{"number":6,"state":"closed","author":"acme-alice","body":"The spec's issue.\n\n<!-- avoozl-spec:widget -->\n"}]`.

The tasks of `lexer`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```
The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```
The tasks of `widget`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `specIssues`, `duplicates`.

Then

- Probe `specIssues` is `{"lexer":3,"parser":1,"widget":null}`.
- Probe `duplicates` is `[4]`.

### A marker in an older issue by a member who can only read is not the spec issue

Rules: [8.2](github-workflow.md#8-spec-issues-and-assignment). Case: `spec-issue-marker-by-reader`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-alice"]`.
- `readers` is `["acme-reader"]`.
- `issueList` is `[{"number":1,"state":"open","author":"acme-reader","author_association":"MEMBER","body":"The spec's issue.\n\n<!-- avoozl-spec:parser -->\n"},{"number":2,"state":"open","author":"acme-alice","author_association":"MEMBER","body":"The spec's issue.\n\n<!-- avoozl-spec:parser -->\n"}]`.

The tasks of `parser`:

```markdown
- [ ] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `specIssues`, `duplicates`.

Then

- Probe `specIssues` is `{"parser":2}`.
- Probe `duplicates` is `[]`.

### The approver's runner publishes the spec issue with the approving pull request's assignees

Rules: [8.1](github-workflow.md#8-spec-issues-and-assignment), [8.2](github-workflow.md#8-spec-issues-and-assignment). Case: `spec-issue-published`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-alice","acme-bob"]`.
- `publish` is `{"spec":"parser","commit":"c1","mergedBy":"acme-alice","assignees":["acme-bob"]}`.

When

- The runner answers `published`.

Then

- The runner creates the spec issue, assigned to `acme-bob`.

### The approver's runner publishes the spec issue with the approving pull request's assignees: on a runner that did not approve

Rules: [8.1](github-workflow.md#8-spec-issues-and-assignment), [8.2](github-workflow.md#8-spec-issues-and-assignment). Case: `spec-issue-published/other-runner`.

Given

- The runner acts as `acme-bob`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-alice","acme-bob"]`.
- `publish` is `{"spec":"parser","commit":"c1","mergedBy":"acme-alice","assignees":["acme-bob"]}`.

When

- The runner answers `published`.

Then

- The runner creates no spec issue.

### The approver's runner publishes the spec issue with the approving pull request's assignees: when a writer's spec issue is already open

Rules: [8.1](github-workflow.md#8-spec-issues-and-assignment), [8.2](github-workflow.md#8-spec-issues-and-assignment). Case: `spec-issue-published/existing`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- `writers` is `["acme-alice","acme-bob"]`.
- `publish` is `{"spec":"parser","commit":"c1","mergedBy":"acme-alice","assignees":["acme-bob"],"existing":7}`.

When

- The runner answers `published`.

Then

- The runner creates no spec issue.

### Only an approver's removal of the stop label clears a stop

Rules: [10.1](github-workflow.md#10-stopping-a-spec), [12.1](github-workflow.md#12-ready-tasks). Case: `stop-cleared`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `alpha` is assigned to `acme-alice`.
- The issue of spec `beta` is assigned to `acme-alice`.
- `writers` is `["acme-alice","acme-bob","acme-owner"]`.
- `approvers` is `["acme-owner"]`.
- `labels` is `{"alpha":[{"event":"labeled","name":"avoozl:stopped","by":"acme-bob"},{"event":"unlabeled","name":"avoozl:stopped","by":"acme-bob"}],"beta":[{"event":"labeled","name":"avoozl:stopped","by":"acme-bob"},{"event":"unlabeled","name":"avoozl:stopped","by":"acme-owner"}]}`.

The tasks of `alpha`:

```markdown
- [ ] `a-1` Build alpha
```
The tasks of `beta`:

```markdown
- [ ] `b-1` Build beta
```

When

- The runner answers `ready`.

Then

- The ready tasks are `beta/b-1`.

### A holder of a stopped spec's task makes no push and does not land it

Rules: [10.2](github-workflow.md#10-stopping-a-spec). Case: `stop-holder`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`, `avoozl/parser/p-2`.
- The issue of spec `parser` is assigned to `acme-alice`.
- The issue of spec `parser` has a stop label.
- `graph` is `{"c1":[],"c2":["c1"]}`.
- `heads` is `{"avoozl/parser/p-2":"c1"}`.
- `land` is `{"task":"parser/p-2","checks":"pass","baseMoved":false,"mode":"direct"}`.
- `push` is `{"branch":"avoozl/parser/p-2","by":[{"runner":"holder","head":"c2"}]}`.

The tasks of `parser`:

```markdown
- [x] `p-1` Read the token table
- [ ] `p-2` Report unknown tokens
- [ ] `p-3` Recover after an unknown token
```

When

- The runner answers `ready`, `push`, `landing`.

Then

- No task is ready.
- Probe `push` is `{"holder":"held"}`.
- Probe `landing` is `{"action":"hold"}`.

### The operator names the stop label, and a default name starts with avoozl:

Rules: [9.2](github-workflow.md#9-labels), [10.1](github-workflow.md#10-stopping-a-spec). Case: `stop-label-configured`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `alpha` is assigned to `acme-alice`.
- The issue of spec `beta` is assigned to `acme-alice`.
- `labels setting` is `{"stop":"hold"}`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labels` is `{"alpha":[{"event":"labeled","name":"avoozl:stopped","by":"acme-bob"}],"beta":[{"event":"labeled","name":"hold","by":"acme-bob"}]}`.

The tasks of `alpha`:

```markdown
- [ ] `a-1` Build alpha
```
The tasks of `beta`:

```markdown
- [ ] `b-1` Build beta
```

When

- The runner answers `ready`.

Then

- The ready tasks are `alpha/a-1`.

### The operator names the stop label, and a default name starts with avoozl:: with no stop label set

Rules: [9.2](github-workflow.md#9-labels), [10.1](github-workflow.md#10-stopping-a-spec). Case: `stop-label-configured/default`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `alpha` is assigned to `acme-alice`.
- The issue of spec `beta` is assigned to `acme-alice`.
- `writers` is `["acme-alice","acme-bob"]`.
- `labels` is `{"alpha":[{"event":"labeled","name":"avoozl:stopped","by":"acme-bob"}],"beta":[{"event":"labeled","name":"hold","by":"acme-bob"}]}`.

The tasks of `alpha`:

```markdown
- [ ] `a-1` Build alpha
```
The tasks of `beta`:

```markdown
- [ ] `b-1` Build beta
```

When

- The runner answers `ready`.

Then

- The ready tasks are `beta/b-1`.

### A stop on a parent spec's issue makes the linked tasks not ready

Rules: [10.1](github-workflow.md#10-stopping-a-spec), [10.2](github-workflow.md#10-stopping-a-spec), [12.1](github-workflow.md#12-ready-tasks). Case: `stop-parent`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `client-v2` is assigned to `acme-alice`.
- The issue of spec `client-parser` is assigned to `acme-alice`.
- The issue of spec `client-formatter` is assigned to `acme-alice`.
- The issue of spec `widget` is assigned to `acme-alice`.
- The issue of spec `client-v2` has a stop label.

The tasks of `client-formatter`:

```markdown
- [ ] `client-formatter-1` Do the first step
```
The tasks of `client-parser`:

```markdown
- [ ] `client-parser-1` Do the first step
```
The tasks of `client-v2`:

```markdown
- [ ] `cv-1` Build [client parser]
- [ ] `cv-2` Build [client formatter]
```
The tasks of `widget`:

```markdown
- [ ] `w-1` Draw the widget
```

When

- The runner answers `ready`.

Then

- The ready tasks are `widget/w-1`.

### A task ID is any code span in the ID grammar, and a bare ID is refused

Rules: [2.1](task-format.md#2-tasks), [15.1](github-workflow.md#15-claims). Case: `task-id-forms`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.
- The issue of spec `bare` is assigned to `acme-alice`.
- The issue of spec `ids` is assigned to `acme-alice`.

The tasks of `bare`:

```markdown
- [ ] q-3 An ID that is not in a code span
```
The tasks of `ids`:

```markdown
- [ ] `forms` Every form of ID (**PARALLEL**)
```

When

- The runner answers `violations`, `ready`, `claim`.

Then

- Probe `violations` is `{"bare":["2.1"],"ids":[]}`.
- The ready tasks are `ids/1.2`, `ids/parse`, `ids/P-4`.
- Probe `claim` is `{"branch":"avoozl/ids/1.2","base":"main","mergeBase":false}`.

### Each broken rule is refused, and clean specs are not

Rules: [2.2](task-format.md#2-tasks), [2.3](task-format.md#2-tasks), [2.4](task-format.md#2-tasks), [2.5](task-format.md#2-tasks), [3.2](task-format.md#3-order), [3.5](task-format.md#3-order), [4.2](task-format.md#4-manual-tasks), [5.1](task-format.md#5-front-matter). Case: `violations`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.

The tasks of `clean`:

```markdown
- [ ] `v-1` Do it
```
The tasks of `dollar-after`:

```markdown
- [ ] `v-1` First
- [ ] `v-2` Second
```
The tasks of `dollar-fact`:

```markdown
- [ ] `v-1` Do it
```
The tasks of `duplicate-id`:

```markdown
- [ ] `v-1` First
- [ ] `v-1` Second
```
The tasks of `front-integration`:

```markdown
- [ ] `v-1` Do it
```
The tasks of `front-kind`:

```markdown
- [ ] `v-1` Do it
```
The tasks of `group-box`:

```markdown
- [ ] `v-1` Group
```
The tasks of `group-bullet`:

```markdown
- [ ] `v-1` Group
```
The tasks of `manual-group`:

```markdown
- [ ] `v-1` Group (**MANUAL**)
```
The tasks of `manual-ok`:

```markdown
- [ ] `v-1` Sign off (**MANUAL**)
```
The tasks of `manual-plain`:

```markdown
- [ ] `v-1` Sign off (MANUAL)
```
The tasks of `no-done`:

```markdown
- [ ] `v-1` Do it
```
The tasks of `parallel-leaf`:

```markdown
- [ ] `v-1` Task (**PARALLEL**)
```
The tasks of `parallel-lowercase`:

```markdown
- [ ] `v-1` Group (**parallel**)
```
The tasks of `parallel-one-child`:

```markdown
- [ ] `v-1` Group (**PARALLEL**)
```

When

- The runner answers `violations`.

Then

- Probe `violations` is `{"clean":[],"dollar-fact":["2.3"],"dollar-after":["2.3"],"duplicate-id":["2.2"],"no-done":["2.4"],"group-bullet":["2.5"],"group-box":["3.2"],"parallel-lowercase":["3.5"],"parallel-leaf":["3.5"],"parallel-one-child":["3.5"],"manual-plain":["4.2"],"manual-group":["4.2"],"manual-ok":[],"front-kind":["5.1"],"front-integration":["5.1"]}`.

### A spec linked twice, or a spec group with sub-items, is refused

Rules: [6.4](task-format.md#6-linked-specs). Case: `violations-links`.

Given

- The runner acts as `acme-alice`.
- The default branch is `main`.
- Origin holds the branches `main`.

The tasks of `a`:

```markdown
- [ ] `a-1` Build [leaf]
- [ ] `a-2` Build [leaf] again
```
The tasks of `b`:

```markdown
- [ ] `b-1` Build [leaf]
```
The tasks of `leaf`:

```markdown
- [ ] `l-1` Do it
```
The tasks of `missing`:

```markdown
- [x] `n-0` Earlier
- [ ] `n-1` Build [gone]
```

When

- The runner answers `violations`.

Then

- Probe `violations` is `{"a":["6.4"],"b":["6.4"],"leaf":[],"missing":["6.4"]}`.

## Rules

### Rule 1.1

- [A spec is one file or one folder, and a name in both is refused](#a-spec-is-one-file-or-one-folder-and-a-name-in-both-is-refused)

### Rule 1.2

- [A spec holds its tasks in tasks.md or one ## Tasks section, not both](#a-spec-holds-its-tasks-in-tasksmd-or-one--tasks-section-not-both)
- [A spec in one file keeps its tasks under ## Tasks](#a-spec-in-one-file-keeps-its-tasks-under--tasks)

### Rule 1.3

- [Subfolders, files that are not Markdown and symlinks are not part of a spec](#subfolders-files-that-are-not-markdown-and-symlinks-are-not-part-of-a-spec)

### Rule 2.1

- [A task ID is any code span in the ID grammar, and a bare ID is refused](#a-task-id-is-any-code-span-in-the-id-grammar-and-a-bare-id-is-refused)

### Rule 2.2

- [Each broken rule is refused, and clean specs are not](#each-broken-rule-is-refused-and-clean-specs-are-not)

### Rule 2.3

- [Each broken rule is refused, and clean specs are not](#each-broken-rule-is-refused-and-clean-specs-are-not)

### Rule 2.4

- [Each broken rule is refused, and clean specs are not](#each-broken-rule-is-refused-and-clean-specs-are-not)

### Rule 2.5

- [Each broken rule is refused, and clean specs are not](#each-broken-rule-is-refused-and-clean-specs-are-not)

### Rule 3.1

- [A manual task is never offered, and the task after it waits](#a-manual-task-is-never-offered-and-the-task-after-it-waits)
- [A parallel group's children wait for the task above the group](#a-parallel-groups-children-wait-for-the-task-above-the-group)
- [The task below a parallel group waits for every child](#the-task-below-a-parallel-group-waits-for-every-child)
- [A task waits for the one above it](#a-task-waits-for-the-one-above-it)

### Rule 3.2

- [Two siblings land at the same time and leave their group open, so the runner ticks it in its own commit](#two-siblings-land-at-the-same-time-and-leave-their-group-open-so-the-runner-ticks-it-in-its-own-commit)
- [The task below a parallel group is ready once every child is ticked](#the-task-below-a-parallel-group-is-ready-once-every-child-is-ticked)
- [A parallel group's children are ready together, in file order](#a-parallel-groups-children-are-ready-together-in-file-order)
- [Each broken rule is refused, and clean specs are not](#each-broken-rule-is-refused-and-clean-specs-are-not)

### Rule 3.3

- [An untagged group inside a parallel group runs in order](#an-untagged-group-inside-a-parallel-group-runs-in-order)
- [A parallel group's children wait for the task above the group](#a-parallel-groups-children-wait-for-the-task-above-the-group)
- [The task below a parallel group waits for every child](#the-task-below-a-parallel-group-waits-for-every-child)
- [The task below a parallel group is ready once every child is ticked](#the-task-below-a-parallel-group-is-ready-once-every-child-is-ticked)
- [A claimed child leaves its siblings ready](#a-claimed-child-leaves-its-siblings-ready)
- [A parallel group's children are ready together, in file order](#a-parallel-groups-children-are-ready-together-in-file-order)

### Rule 3.4

- [An untagged group inside a parallel group runs in order](#an-untagged-group-inside-a-parallel-group-runs-in-order)

### Rule 3.5

- [Each broken rule is refused, and clean specs are not](#each-broken-rule-is-refused-and-clean-specs-are-not)

### Rule 3.6

- [A phase opens once every task above it is ticked](#a-phase-opens-once-every-task-above-it-is-ticked)
- [The first task of a phase waits for the phase above](#the-first-task-of-a-phase-waits-for-the-phase-above)
- [A spec in one file keeps its tasks under ## Tasks](#a-spec-in-one-file-keeps-its-tasks-under--tasks)

### Rule 4.1

- [A manual task is never offered, and the task after it waits](#a-manual-task-is-never-offered-and-the-task-after-it-waits)
- [A manual task on an integration branch is ticked on that branch](#a-manual-task-on-an-integration-branch-is-ticked-on-that-branch)
- [A manual task is ticked on the specs branch when the base is the default branch](#a-manual-task-is-ticked-on-the-specs-branch-when-the-base-is-the-default-branch)
- [A ticked manual task releases the task after it](#a-ticked-manual-task-releases-the-task-after-it)

### Rule 4.2

- [Each broken rule is refused, and clean specs are not](#each-broken-rule-is-refused-and-clean-specs-are-not)

### Rule 5.1

- [Each broken rule is refused, and clean specs are not](#each-broken-rule-is-refused-and-clean-specs-are-not)

### Rule 5.2

- [A spec names the one repository it changes when the runner runs several](#a-spec-names-the-one-repository-it-changes-when-the-runner-runs-several)

### Rule 5.3

- [A spec names the one repository it changes when the runner runs several](#a-spec-names-the-one-repository-it-changes-when-the-runner-runs-several)

### Rule 6.1

- [A linked spec's tasks run in the linked spec's own order](#a-linked-specs-tasks-run-in-the-linked-specs-own-order)
- [A task that links a spec waits for the task above it](#a-task-that-links-a-spec-waits-for-the-task-above-it)
- [A spec in one file keeps its tasks under ## Tasks](#a-spec-in-one-file-keeps-its-tasks-under--tasks)

### Rule 6.2

- [A linked spec's tasks run in the linked spec's own order](#a-linked-specs-tasks-run-in-the-linked-specs-own-order)
- [A task that links a spec waits for the task above it](#a-task-that-links-a-spec-waits-for-the-task-above-it)

### Rule 6.3

- [A runner's tick of a linked spec and its spec group approves nothing and keeps both approvals](#a-runners-tick-of-a-linked-spec-and-its-spec-group-approves-nothing-and-keeps-both-approvals)

### Rule 6.4

- [A spec linked twice, or a spec group with sub-items, is refused](#a-spec-linked-twice-or-a-spec-group-with-sub-items-is-refused)

### Rule 6.5

- [A linked spec's tasks run in the linked spec's own order](#a-linked-specs-tasks-run-in-the-linked-specs-own-order)

### Rule 7.1

- [A pull request an approver merged approves, whoever authored its commit](#a-pull-request-an-approver-merged-approves-whoever-authored-its-commit)

### Rule 7.2

- [With declared branch protection the commit's author approves](#with-declared-branch-protection-the-commits-author-approves)
- [With declared branch protection a stranger's commit approves nothing](#with-declared-branch-protection-a-strangers-commit-approves-nothing)
- [A pull request an approver merged approves, whoever authored its commit](#a-pull-request-an-approver-merged-approves-whoever-authored-its-commit)
- [A pull request a stranger merged approves nothing, even under an approver's author email](#a-pull-request-a-stranger-merged-approves-nothing-even-under-an-approvers-author-email)
- [An approver's verified signature approves, whoever authored the commit](#an-approvers-verified-signature-approves-whoever-authored-the-commit)
- [GitHub's own signature on a web commit names no approver](#githubs-own-signature-on-a-web-commit-names-no-approver)
- [A spoofed author email approves nothing without GitHub's evidence](#a-spoofed-author-email-approves-nothing-without-githubs-evidence)
- [A text change by a non-approver needs a new approval](#a-text-change-by-a-non-approver-needs-a-new-approval)
- [A tick by a non-approver keeps the approval](#a-tick-by-a-non-approver-keeps-the-approval)

### Rule 7.3

- [A text change by a non-approver needs a new approval](#a-text-change-by-a-non-approver-needs-a-new-approval)
- [A checkbox-only commit keeps the approval](#a-checkbox-only-commit-keeps-the-approval)
- [A claim does not tick when the approved task text changed after its lease](#a-claim-does-not-tick-when-the-approved-task-text-changed-after-its-lease)
- [A claim lands when the approved task text is the text its lease recorded](#a-claim-lands-when-the-approved-task-text-is-the-text-its-lease-recorded)
- [An approved task text changes during a claim](#an-approved-task-text-changes-during-a-claim)
- [An approved task text changes during a claim: another task's text changes](#an-approved-task-text-changes-during-a-claim-another-tasks-text-changes)

### Rule 7.4

- [A checkbox-only commit keeps the approval](#a-checkbox-only-commit-keeps-the-approval)
- [A runner's tick of a linked spec and its spec group approves nothing and keeps both approvals](#a-runners-tick-of-a-linked-spec-and-its-spec-group-approves-nothing-and-keeps-both-approvals)
- [A tick by a non-approver keeps the approval](#a-tick-by-a-non-approver-keeps-the-approval)

### Rule 7.5

- [A runner's tick of a linked spec and its spec group approves nothing and keeps both approvals](#a-runners-tick-of-a-linked-spec-and-its-spec-group-approves-nothing-and-keeps-both-approvals)

### Rule 8.1

- [The approver's runner publishes the spec issue with the approving pull request's assignees](#the-approvers-runner-publishes-the-spec-issue-with-the-approving-pull-requests-assignees)
- [The approver's runner publishes the spec issue with the approving pull request's assignees: on a runner that did not approve](#the-approvers-runner-publishes-the-spec-issue-with-the-approving-pull-requests-assignees-on-a-runner-that-did-not-approve)
- [The approver's runner publishes the spec issue with the approving pull request's assignees: when a writer's spec issue is already open](#the-approvers-runner-publishes-the-spec-issue-with-the-approving-pull-requests-assignees-when-a-writers-spec-issue-is-already-open)

### Rule 8.2

- [A spec issue is found by its marker in an open writer's issue](#a-spec-issue-is-found-by-its-marker-in-an-open-writers-issue)
- [A marker in an older issue by a member who can only read is not the spec issue](#a-marker-in-an-older-issue-by-a-member-who-can-only-read-is-not-the-spec-issue)
- [The approver's runner publishes the spec issue with the approving pull request's assignees](#the-approvers-runner-publishes-the-spec-issue-with-the-approving-pull-requests-assignees)
- [The approver's runner publishes the spec issue with the approving pull request's assignees: on a runner that did not approve](#the-approvers-runner-publishes-the-spec-issue-with-the-approving-pull-requests-assignees-on-a-runner-that-did-not-approve)
- [The approver's runner publishes the spec issue with the approving pull request's assignees: when a writer's spec issue is already open](#the-approvers-runner-publishes-the-spec-issue-with-the-approving-pull-requests-assignees-when-a-writers-spec-issue-is-already-open)

### Rule 8.3

- [A runner with no GitHub remote runs its own specs](#a-runner-with-no-github-remote-runs-its-own-specs)
- [A spec with no spec issue does not run](#a-spec-with-no-spec-issue-does-not-run)
- [A spec with no assignee does not run](#a-spec-with-no-assignee-does-not-run)
- [A spec assigned to another login does not run](#a-spec-assigned-to-another-login-does-not-run)
- [A spec assigned to two logins does not run](#a-spec-assigned-to-two-logins-does-not-run)
- [A linked spec runs only when its parent's issue is assigned too](#a-linked-spec-runs-only-when-its-parents-issue-is-assigned-too)

### Rule 8.4

- [Two runners resume one handed-off claim, and the first lease create wins](#two-runners-resume-one-handed-off-claim-and-the-first-lease-create-wins)

### Rule 9.1

- [A required label counts only from a writer, and an excluded label holds work whoever added it](#a-required-label-counts-only-from-a-writer-and-an-excluded-label-holds-work-whoever-added-it)
- [A labeled issue is a task only while a writer's label authorizes its text and the runner is its only assignee](#a-labeled-issue-is-a-task-only-while-a-writers-label-authorizes-its-text-and-the-runner-is-its-only-assignee)

### Rule 9.2

- [The operator names the stop label, and a default name starts with avoozl:](#the-operator-names-the-stop-label-and-a-default-name-starts-with-avoozl)
- [The operator names the stop label, and a default name starts with avoozl:: with no stop label set](#the-operator-names-the-stop-label-and-a-default-name-starts-with-avoozl-with-no-stop-label-set)

### Rule 10.1

- [Only an approver's removal of the stop label clears a stop](#only-an-approvers-removal-of-the-stop-label-clears-a-stop)
- [The operator names the stop label, and a default name starts with avoozl:](#the-operator-names-the-stop-label-and-a-default-name-starts-with-avoozl)
- [The operator names the stop label, and a default name starts with avoozl:: with no stop label set](#the-operator-names-the-stop-label-and-a-default-name-starts-with-avoozl-with-no-stop-label-set)
- [A stop on a parent spec's issue makes the linked tasks not ready](#a-stop-on-a-parent-specs-issue-makes-the-linked-tasks-not-ready)

### Rule 10.2

- [A runner delivers nothing while the task's spec is stopped](#a-runner-delivers-nothing-while-the-tasks-spec-is-stopped)
- [A holder of a stopped spec's task makes no push and does not land it](#a-holder-of-a-stopped-specs-task-makes-no-push-and-does-not-land-it)
- [A stop on a parent spec's issue makes the linked tasks not ready](#a-stop-on-a-parent-specs-issue-makes-the-linked-tasks-not-ready)

### Rule 11.1

- [A labeled issue is a task only while a writer's label authorizes its text and the runner is its only assignee](#a-labeled-issue-is-a-task-only-while-a-writers-label-authorizes-its-text-and-the-runner-is-its-only-assignee)

### Rule 11.2

- [A labeled issue is a task only while a writer's label authorizes its text and the runner is its only assignee](#a-labeled-issue-is-a-task-only-while-a-writers-label-authorizes-its-text-and-the-runner-is-its-only-assignee)

### Rule 11.3

- [Landing closes a labeled issue only after the issue is checked again](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again)
- [Landing closes a labeled issue only after the issue is checked again: edited after the label](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again-edited-after-the-label)
- [Landing closes a labeled issue only after the issue is checked again: assigned to someone else](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again-assigned-to-someone-else)
- [Landing closes a labeled issue only after the issue is checked again: labeled again after its work started](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again-labeled-again-after-its-work-started)

### Rule 11.4

- [Landing closes a labeled issue only after the issue is checked again](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again)
- [Landing closes a labeled issue only after the issue is checked again: edited after the label](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again-edited-after-the-label)
- [Landing closes a labeled issue only after the issue is checked again: assigned to someone else](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again-assigned-to-someone-else)
- [Landing closes a labeled issue only after the issue is checked again: labeled again after its work started](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again-labeled-again-after-its-work-started)

### Rule 11.5

- [A labeled pull request is a task at its authorized head only while a writer's label authorizes its text and head and the runner is its only assignee](#a-labeled-pull-request-is-a-task-at-its-authorized-head-only-while-a-writers-label-authorizes-its-text-and-head-and-the-runner-is-its-only-assignee)

### Rule 11.6

- [A labeled pull request is a task at its authorized head only while a writer's label authorizes its text and head and the runner is its only assignee](#a-labeled-pull-request-is-a-task-at-its-authorized-head-only-while-a-writers-label-authorizes-its-text-and-head-and-the-runner-is-its-only-assignee)

### Rule 11.7

- [A labeled pull request is a task at its authorized head only while a writer's label authorizes its text and head and the runner is its only assignee](#a-labeled-pull-request-is-a-task-at-its-authorized-head-only-while-a-writers-label-authorizes-its-text-and-head-and-the-runner-is-its-only-assignee)

### Rule 11.10

- [The run gate holds a labeled pull request that changes what runs until a person runs that exact head](#the-run-gate-holds-a-labeled-pull-request-that-changes-what-runs-until-a-person-runs-that-exact-head)

### Rule 11.13

- [Right before merging, the runner checks a labeled pull request again](#right-before-merging-the-runner-checks-a-labeled-pull-request-again)
- [Right before merging, the runner checks a labeled pull request again: after its own push](#right-before-merging-the-runner-checks-a-labeled-pull-request-again-after-its-own-push)
- [Right before merging, the runner checks a labeled pull request again: after its author pushed](#right-before-merging-the-runner-checks-a-labeled-pull-request-again-after-its-author-pushed)
- [Right before merging, the runner checks a labeled pull request again: after an edit](#right-before-merging-the-runner-checks-a-labeled-pull-request-again-after-an-edit)
- [Right before merging, the runner checks a labeled pull request again: after a new label](#right-before-merging-the-runner-checks-a-labeled-pull-request-again-after-a-new-label)

### Rule 12.1

- [A spec with no spec issue does not run](#a-spec-with-no-spec-issue-does-not-run)
- [A spec with no assignee does not run](#a-spec-with-no-assignee-does-not-run)
- [A spec assigned to another login does not run](#a-spec-assigned-to-another-login-does-not-run)
- [A spec assigned to two logins does not run](#a-spec-assigned-to-two-logins-does-not-run)
- [A required label counts only from a writer, and an excluded label holds work whoever added it](#a-required-label-counts-only-from-a-writer-and-an-excluded-label-holds-work-whoever-added-it)
- [A merged pull request whose branch GitHub deleted is landed work awaiting its tick](#a-merged-pull-request-whose-branch-github-deleted-is-landed-work-awaiting-its-tick)
- [A claimed child leaves its siblings ready](#a-claimed-child-leaves-its-siblings-ready)
- [A fresh claim after a restart holds no landed work](#a-fresh-claim-after-a-restart-holds-no-landed-work)
- [A pull request merges and GitHub deletes its branch before the tick](#a-pull-request-merges-and-github-deletes-its-branch-before-the-tick)
- [A claim branch takes the task, and the next waits](#a-claim-branch-takes-the-task-and-the-next-waits)
- [A spec with every task ticked has nothing ready](#a-spec-with-every-task-ticked-has-nothing-ready)
- [A task waits for the one above it](#a-task-waits-for-the-one-above-it)
- [Only an approver's removal of the stop label clears a stop](#only-an-approvers-removal-of-the-stop-label-clears-a-stop)
- [A stop on a parent spec's issue makes the linked tasks not ready](#a-stop-on-a-parent-specs-issue-makes-the-linked-tasks-not-ready)

### Rule 12.2

- [Landing closes a labeled issue only after the issue is checked again](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again)
- [Landing closes a labeled issue only after the issue is checked again: edited after the label](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again-edited-after-the-label)
- [Landing closes a labeled issue only after the issue is checked again: assigned to someone else](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again-assigned-to-someone-else)
- [Landing closes a labeled issue only after the issue is checked again: labeled again after its work started](#landing-closes-a-labeled-issue-only-after-the-issue-is-checked-again-labeled-again-after-its-work-started)
- [A runner claims only a ready task](#a-runner-claims-only-a-ready-task)

### Rule 12.3

- [A full queue defers claims there and the claim goes to a repository with capacity](#a-full-queue-defers-claims-there-and-the-claim-goes-to-a-repository-with-capacity)
- [A full queue defers claims there and the claim goes to a repository with capacity: a landed patch opens capacity](#a-full-queue-defers-claims-there-and-the-claim-goes-to-a-repository-with-capacity-a-landed-patch-opens-capacity)

### Rule 13.1

- [A full queue defers claims there and the claim goes to a repository with capacity](#a-full-queue-defers-claims-there-and-the-claim-goes-to-a-repository-with-capacity)
- [A full queue defers claims there and the claim goes to a repository with capacity: a landed patch opens capacity](#a-full-queue-defers-claims-there-and-the-claim-goes-to-a-repository-with-capacity-a-landed-patch-opens-capacity)
- [An untagged group inside a parallel group runs in order](#an-untagged-group-inside-a-parallel-group-runs-in-order)
- [A parallel group's children are ready together, in file order](#a-parallel-groups-children-are-ready-together-in-file-order)
- [On a tie in waiting tasks, the longer chain goes first](#on-a-tie-in-waiting-tasks-the-longer-chain-goes-first)
- [Two runners race for one claim](#two-runners-race-for-one-claim)
- [Two runners race for one claim: the second runner is not the assignee](#two-runners-race-for-one-claim-the-second-runner-is-not-the-assignee)

### Rule 13.2

- [A parallel group's children are ready together, in file order](#a-parallel-groups-children-are-ready-together-in-file-order)
- [On a tie in waiting tasks, the longer chain goes first](#on-a-tie-in-waiting-tasks-the-longer-chain-goes-first)

### Rule 14.1

- [With no branch named for the spec, tasks land on the default branch](#with-no-branch-named-for-the-spec-tasks-land-on-the-default-branch)
- [A claim on an integration branch merges the default branch in first](#a-claim-on-an-integration-branch-merges-the-default-branch-in-first)
- [An integration branch that already holds the default branch is not merged](#an-integration-branch-that-already-holds-the-default-branch-is-not-merged)
- [A linked spec lands on the branch named for its parent](#a-linked-spec-lands-on-the-branch-named-for-its-parent)

### Rule 14.2

- [A runner neither creates an integration branch nor merges one into the default branch](#a-runner-neither-creates-an-integration-branch-nor-merges-one-into-the-default-branch)

### Rule 14.3

- [A claim on an integration branch merges the default branch in first](#a-claim-on-an-integration-branch-merges-the-default-branch-in-first)
- [No task is claimed on an integration branch while merging the default branch into it conflicts](#no-task-is-claimed-on-an-integration-branch-while-merging-the-default-branch-into-it-conflicts)
- [An integration branch that already holds the default branch is not merged](#an-integration-branch-that-already-holds-the-default-branch-is-not-merged)
- [Tasks claimed together on an integration branch start from one merge of the default branch](#tasks-claimed-together-on-an-integration-branch-start-from-one-merge-of-the-default-branch)

### Rule 14.4

- [Tasks claimed together on an integration branch start from one merge of the default branch](#tasks-claimed-together-on-an-integration-branch-start-from-one-merge-of-the-default-branch)

### Rule 14.5

- [No task is claimed on an integration branch while merging the default branch into it conflicts](#no-task-is-claimed-on-an-integration-branch-while-merging-the-default-branch-into-it-conflicts)

### Rule 14.6

- [A linked spec held by its parent's integration branch is ticked there](#a-linked-spec-held-by-its-parents-integration-branch-is-ticked-there)
- [A linked spec its parent's integration branch does not hold is ticked on the specs branch](#a-linked-spec-its-parents-integration-branch-does-not-hold-is-ticked-on-the-specs-branch)
- [Landed work with no tick on an integration branch is ticked there](#landed-work-with-no-tick-on-an-integration-branch-is-ticked-there)
- [Landing on an integration branch is interrupted before the tick, and recovery runs twice](#landing-on-an-integration-branch-is-interrupted-before-the-tick-and-recovery-runs-twice)

### Rule 15.1

- [A claim takes the generation above leases its deleted branch left](#a-claim-takes-the-generation-above-leases-its-deleted-branch-left)
- [A fresh claim after a restart holds no landed work](#a-fresh-claim-after-a-restart-holds-no-landed-work-1)
- [A runner claims only a ready task](#a-runner-claims-only-a-ready-task)
- [A fresh claim after a restart holds no landed work](#a-fresh-claim-after-a-restart-holds-no-landed-work)
- [Landing on an integration branch is interrupted before the tick, and recovery runs twice](#landing-on-an-integration-branch-is-interrupted-before-the-tick-and-recovery-runs-twice)
- [Two runners race for one claim](#two-runners-race-for-one-claim)
- [Two runners race for one claim: the second runner is not the assignee](#two-runners-race-for-one-claim-the-second-runner-is-not-the-assignee)
- [A runner that restarts with an empty cache keeps its own claim](#a-runner-that-restarts-with-an-empty-cache-keeps-its-own-claim)
- [A claim branch takes the task, and the next waits](#a-claim-branch-takes-the-task-and-the-next-waits)
- [A task waits for the one above it](#a-task-waits-for-the-one-above-it)
- [A task ID is any code span in the ID grammar, and a bare ID is refused](#a-task-id-is-any-code-span-in-the-id-grammar-and-a-bare-id-is-refused)

### Rule 15.2

- [Two runners race for one claim](#two-runners-race-for-one-claim)
- [Two runners race for one claim: the second runner is not the assignee](#two-runners-race-for-one-claim-the-second-runner-is-not-the-assignee)

### Rule 15.3

- [Without a takeover commit the old holder's push to its own claim branch is accepted](#without-a-takeover-commit-the-old-holders-push-to-its-own-claim-branch-is-accepted)
- [The old holder's push is rejected once the new holder pushed a takeover commit](#the-old-holders-push-is-rejected-once-the-new-holder-pushed-a-takeover-commit)
- [Two runners resume one handed-off claim, and the first lease create wins](#two-runners-resume-one-handed-off-claim-and-the-first-lease-create-wins)
- [A runner that restarts with an empty cache keeps its own claim](#a-runner-that-restarts-with-an-empty-cache-keeps-its-own-claim)
- [A stale holder's push is rejected after a takeover](#a-stale-holders-push-is-rejected-after-a-takeover)

### Rule 15.4

- [A runner never takes or deletes another login's stale claim](#a-runner-never-takes-or-deletes-another-logins-stale-claim)

### Rule 15.5

- [A claim takes the generation above leases its deleted branch left](#a-claim-takes-the-generation-above-leases-its-deleted-branch-left)
- [The newest lease is the highest generation, whatever its age](#the-newest-lease-is-the-highest-generation-whatever-its-age)
- [Two runners resume one handed-off claim, and the first lease create wins](#two-runners-resume-one-handed-off-claim-and-the-first-lease-create-wins)
- [Two runners race for one claim](#two-runners-race-for-one-claim)
- [Two runners race for one claim: the second runner is not the assignee](#two-runners-race-for-one-claim-the-second-runner-is-not-the-assignee)
- [A stale holder's push is rejected after a takeover](#a-stale-holders-push-is-rejected-after-a-takeover)

### Rule 15.6

- [A lease that carries a timed wait and is renewed on time is not taken over](#a-lease-that-carries-a-timed-wait-and-is-renewed-on-time-is-not-taken-over)
- [The newest lease is the highest generation, whatever its age](#the-newest-lease-is-the-highest-generation-whatever-its-age)
- [A runner deletes only its own claim branch, with the task's leases](#a-runner-deletes-only-its-own-claim-branch-with-the-tasks-leases)
- [Two runners resume one handed-off claim, and the first lease create wins](#two-runners-resume-one-handed-off-claim-and-the-first-lease-create-wins)
- [A live lease is not taken](#a-live-lease-is-not-taken)
- [A stale lease is replaced by the next generation](#a-stale-lease-is-replaced-by-the-next-generation)

### Rule 15.7

- [The old holder's push is rejected once the new holder pushed a takeover commit](#the-old-holders-push-is-rejected-once-the-new-holder-pushed-a-takeover-commit)
- [A lease that carries a timed wait and is renewed on time is not taken over](#a-lease-that-carries-a-timed-wait-and-is-renewed-on-time-is-not-taken-over)
- [A lease that carries a timed wait and is left past the stale hours is taken over](#a-lease-that-carries-a-timed-wait-and-is-left-past-the-stale-hours-is-taken-over)
- [The newest lease is the highest generation, whatever its age](#the-newest-lease-is-the-highest-generation-whatever-its-age)
- [Two runners resume one handed-off claim, and the first lease create wins](#two-runners-resume-one-handed-off-claim-and-the-first-lease-create-wins)
- [A live lease is not taken](#a-live-lease-is-not-taken)
- [A stale lease is replaced by the next generation](#a-stale-lease-is-replaced-by-the-next-generation)
- [A runner that restarts with an empty cache keeps its own claim](#a-runner-that-restarts-with-an-empty-cache-keeps-its-own-claim)
- [A stale holder's push is rejected after a takeover](#a-stale-holders-push-is-rejected-after-a-takeover)

### Rule 15.8

- [The old holder's push is rejected once the new holder pushed a takeover commit](#the-old-holders-push-is-rejected-once-the-new-holder-pushed-a-takeover-commit)
- [A lease that carries a timed wait and is left past the stale hours is taken over](#a-lease-that-carries-a-timed-wait-and-is-left-past-the-stale-hours-is-taken-over)
- [A stale holder's push is rejected after a takeover](#a-stale-holders-push-is-rejected-after-a-takeover)

### Rule 15.9

- [The old holder's push is rejected once the new holder pushed a takeover commit](#the-old-holders-push-is-rejected-once-the-new-holder-pushed-a-takeover-commit)
- [A stale holder's push is rejected after a takeover](#a-stale-holders-push-is-rejected-after-a-takeover)

### Rule 15.10

- [A claim does not tick when the approved task text changed after its lease](#a-claim-does-not-tick-when-the-approved-task-text-changed-after-its-lease)
- [A claim lands when the approved task text is the text its lease recorded](#a-claim-lands-when-the-approved-task-text-is-the-text-its-lease-recorded)
- [An approved task text changes during a claim](#an-approved-task-text-changes-during-a-claim)
- [An approved task text changes during a claim: another task's text changes](#an-approved-task-text-changes-during-a-claim-another-tasks-text-changes)

### Rule 15.11

- [A resume copies the run's Member blocks](#a-resume-copies-the-runs-member-blocks)

### Rule 16.1

- [A base that moved is merged into the claim branch before the checks](#a-base-that-moved-is-merged-into-the-claim-branch-before-the-checks)
- [Direct landing fast-forwards the base and deletes the claim branch](#direct-landing-fast-forwards-the-base-and-deletes-the-claim-branch)
- [Landed work with no tick is ticked on the specs branch, then the claim branch goes](#landed-work-with-no-tick-is-ticked-on-the-specs-branch-then-the-claim-branch-goes)

### Rule 16.2

- [A linked spec held by its parent's integration branch is ticked there](#a-linked-spec-held-by-its-parents-integration-branch-is-ticked-there)
- [A linked spec its parent's integration branch does not hold is ticked on the specs branch](#a-linked-spec-its-parents-integration-branch-does-not-hold-is-ticked-on-the-specs-branch)
- [Direct landing fast-forwards the base and deletes the claim branch](#direct-landing-fast-forwards-the-base-and-deletes-the-claim-branch)
- [Landed work with no tick on an integration branch is ticked there](#landed-work-with-no-tick-on-an-integration-branch-is-ticked-there)
- [A merged pull request whose branch GitHub deleted is landed work awaiting its tick](#a-merged-pull-request-whose-branch-github-deleted-is-landed-work-awaiting-its-tick)
- [Landed work with no tick is ticked on the specs branch, then the claim branch goes](#landed-work-with-no-tick-is-ticked-on-the-specs-branch-then-the-claim-branch-goes)
- [Landing on an integration branch is interrupted before the tick, and recovery runs twice](#landing-on-an-integration-branch-is-interrupted-before-the-tick-and-recovery-runs-twice)
- [A pull request merges and GitHub deletes its branch before the tick](#a-pull-request-merges-and-github-deletes-its-branch-before-the-tick)
- [An approved task text changes during a claim](#an-approved-task-text-changes-during-a-claim)
- [An approved task text changes during a claim: another task's text changes](#an-approved-task-text-changes-during-a-claim-another-tasks-text-changes)

### Rule 16.3

- [A merge of an auto pull request is guarded by the checked head, and a moved base is merged in first](#a-merge-of-an-auto-pull-request-is-guarded-by-the-checked-head-and-a-moved-base-is-merged-in-first)
- [A base that moved is merged into the claim branch before the checks](#a-base-that-moved-is-merged-into-the-claim-branch-before-the-checks)
- [Failing checks land nothing](#failing-checks-land-nothing)

### Rule 16.4

- [A force push and a rebase of a shared branch are refused](#a-force-push-and-a-rebase-of-a-shared-branch-are-refused)

### Rule 16.5

- [A merged pull request whose head is not the checked commit is not landed work](#a-merged-pull-request-whose-head-is-not-the-checked-commit-is-not-landed-work)
- [A fresh claim after a restart holds no landed work](#a-fresh-claim-after-a-restart-holds-no-landed-work-1)
- [Landed work with no tick on an integration branch is ticked there](#landed-work-with-no-tick-on-an-integration-branch-is-ticked-there)
- [A merged pull request whose branch GitHub deleted is landed work awaiting its tick](#a-merged-pull-request-whose-branch-github-deleted-is-landed-work-awaiting-its-tick)
- [Landed work with no tick is ticked on the specs branch, then the claim branch goes](#landed-work-with-no-tick-is-ticked-on-the-specs-branch-then-the-claim-branch-goes)
- [A fresh claim after a restart holds no landed work](#a-fresh-claim-after-a-restart-holds-no-landed-work)
- [Landing on an integration branch is interrupted before the tick, and recovery runs twice](#landing-on-an-integration-branch-is-interrupted-before-the-tick-and-recovery-runs-twice)
- [A pull request merges and GitHub deletes its branch before the tick](#a-pull-request-merges-and-github-deletes-its-branch-before-the-tick)

### Rule 17.1

- [Direct landing fast-forwards the base and deletes the claim branch](#direct-landing-fast-forwards-the-base-and-deletes-the-claim-branch)

### Rule 17.2

- [A draft pull request is opened and never merged by the runner](#a-draft-pull-request-is-opened-and-never-merged-by-the-runner)

### Rule 17.3

- [A ready pull request is opened and left to a person](#a-ready-pull-request-is-opened-and-left-to-a-person)
- [A pull request merges and GitHub deletes its branch before the tick](#a-pull-request-merges-and-github-deletes-its-branch-before-the-tick)

### Rule 17.4

- [An auto pull request is merged by the runner once checks pass](#an-auto-pull-request-is-merged-by-the-runner-once-checks-pass)
- [A merge of an auto pull request is guarded by the checked head, and a moved base is merged in first](#a-merge-of-an-auto-pull-request-is-guarded-by-the-checked-head-and-a-moved-base-is-merged-in-first)

### Rule 17.5

- [With landing off the runner pushes the claim branch only](#with-landing-off-the-runner-pushes-the-claim-branch-only)

### Rule 17.6

- [A pull request merges and GitHub deletes its branch before the tick](#a-pull-request-merges-and-github-deletes-its-branch-before-the-tick)

### Rule 17.7

- [Auto-merge is armed only once the current base is merged in and the checks passed](#auto-merge-is-armed-only-once-the-current-base-is-merged-in-and-the-checks-passed)
- [Auto-merge is armed only once the current base is merged in and the checks passed: while the head is behind the base](#auto-merge-is-armed-only-once-the-current-base-is-merged-in-and-the-checks-passed-while-the-head-is-behind-the-base)
- [Auto-merge is armed only once the current base is merged in and the checks passed: while the checks still run](#auto-merge-is-armed-only-once-the-current-base-is-merged-in-and-the-checks-passed-while-the-checks-still-run)

### Rule 18.1

- [Landed work with no tick on an integration branch is ticked there](#landed-work-with-no-tick-on-an-integration-branch-is-ticked-there)
- [A manual task on an integration branch is ticked on that branch](#a-manual-task-on-an-integration-branch-is-ticked-on-that-branch)
- [A manual task is ticked on the specs branch when the base is the default branch](#a-manual-task-is-ticked-on-the-specs-branch-when-the-base-is-the-default-branch)
- [Landing on an integration branch is interrupted before the tick, and recovery runs twice](#landing-on-an-integration-branch-is-interrupted-before-the-tick-and-recovery-runs-twice)
- [A spec in one file keeps its tasks under ## Tasks](#a-spec-in-one-file-keeps-its-tasks-under--tasks)

### Rule 19.1

- [Review findings go to the spec issue as advice naming the task and the commit](#review-findings-go-to-the-spec-issue-as-advice-naming-the-task-and-the-commit)

### Rule 19.2

- [Review findings go to the spec issue as advice naming the task and the commit](#review-findings-go-to-the-spec-issue-as-advice-naming-the-task-and-the-commit)

### Rule 20.1

- [A push to the base needs passing checks on that exact head](#a-push-to-the-base-needs-passing-checks-on-that-exact-head)

### Rule 20.2

- [A draft pull request is never merged, marked ready or auto-merged](#a-draft-pull-request-is-never-merged-marked-ready-or-auto-merged)

### Rule 20.3

- [A label a non-writer added is not acted on](#a-label-a-non-writer-added-is-not-acted-on)

### Rule 20.4

- [A force push and a rebase of a shared branch are refused](#a-force-push-and-a-rebase-of-a-shared-branch-are-refused)

### Rule 20.5

- [A runner deletes only its own claim branch, with the task's leases](#a-runner-deletes-only-its-own-claim-branch-with-the-tasks-leases)

### Rule 20.6

- [A runner grants no approval](#a-runner-grants-no-approval)

### Rule 20.7

- [A spec assigned to another login is not run](#a-spec-assigned-to-another-login-is-not-run)

### Rule 20.8

- [Comment text is never an instruction, and only an approver's reply answers a pending action](#comment-text-is-never-an-instruction-and-only-an-approvers-reply-answers-a-pending-action)

### Rule 20.9

- [Only the repository's own checks run](#only-the-repositorys-own-checks-run)

### Rule 20.10

- [A public repository gets no private name, path or host](#a-public-repository-gets-no-private-name-path-or-host)

### Rule 21.1

- [A writer's review on the early review pull request goes to the task's worker](#a-writers-review-on-the-early-review-pull-request-goes-to-the-tasks-worker)
- [A writer's comment on a labeled issue goes to the task of that issue](#a-writers-comment-on-a-labeled-issue-goes-to-the-task-of-that-issue)
- [A writer's comment on the task's pull request goes to the task](#a-writers-comment-on-the-tasks-pull-request-goes-to-the-task)
- [A writer's line comment on the task's pull request goes to the task](#a-writers-line-comment-on-the-tasks-pull-request-goes-to-the-task)
- [A writer's review on the task's pull request goes to the task](#a-writers-review-on-the-tasks-pull-request-goes-to-the-task)
- [A spec issue comment that writes a task ID outside a code span goes to no worker](#a-spec-issue-comment-that-writes-a-task-id-outside-a-code-span-goes-to-no-worker)
- [A spec issue comment that names a task in a code span goes to that task](#a-spec-issue-comment-that-names-a-task-in-a-code-span-goes-to-that-task)
- [A spec issue comment that names a task of another spec goes to no worker](#a-spec-issue-comment-that-names-a-task-of-another-spec-goes-to-no-worker)
- [A spec issue comment that names no task goes to no worker](#a-spec-issue-comment-that-names-no-task-goes-to-no-worker)

### Rule 21.2

- [A comment from a bot the repository lists is delivered](#a-comment-from-a-bot-the-repository-lists-is-delivered)
- [A comment from a bot the repository does not list is shown and not delivered](#a-comment-from-a-bot-the-repository-does-not-list-is-shown-and-not-delivered)
- [A comment the runner posted itself is neither delivered nor shown](#a-comment-the-runner-posted-itself-is-neither-delivered-nor-shown)
- [A comment from an author with no write access is shown and not delivered](#a-comment-from-an-author-with-no-write-access-is-shown-and-not-delivered)
- [A person whose login matches a listed bot is not counted as that bot](#a-person-whose-login-matches-a-listed-bot-is-not-counted-as-that-bot)

### Rule 21.3

- [A new lease copies the Feedback lines, so the new holder sends only later items](#a-new-lease-copies-the-feedback-lines-so-the-new-holder-sends-only-later-items)
- [A Feedback line covers what is older than its window and what it lists, and the rest is delivered](#a-feedback-line-covers-what-is-older-than-its-window-and-what-it-lists-and-the-rest-is-delivered)
- [A key is delivered once, however often the runner reads it](#a-key-is-delivered-once-however-often-the-runner-reads-it)

### Rule 21.4

- [A runner that does not hold the newest lease delivers nothing](#a-runner-that-does-not-hold-the-newest-lease-delivers-nothing)
- [A runner delivers nothing while the task's spec is stopped](#a-runner-delivers-nothing-while-the-tasks-spec-is-stopped)

### Rule 21.5

- [A comment on a done task is shown and does not reopen it](#a-comment-on-a-done-task-is-shown-and-does-not-reopen-it)

### Rule 21.6

- [A comment that asks for more than the task makes one decision for a person and no spec change](#a-comment-that-asks-for-more-than-the-task-makes-one-decision-for-a-person-and-no-spec-change)

### Rule 22.1

- [The first checkpoint pushes the claim branch and opens one draft pull request to the base](#the-first-checkpoint-pushes-the-claim-branch-and-opens-one-draft-pull-request-to-the-base)

### Rule 22.2

- [A checkpoint with a content hit pushes nothing and opens nothing](#a-checkpoint-with-a-content-hit-pushes-nothing-and-opens-nothing)
- [The first checkpoint pushes the claim branch and opens one draft pull request to the base](#the-first-checkpoint-pushes-the-claim-branch-and-opens-one-draft-pull-request-to-the-base)

### Rule 22.3

- [A later checkpoint pushes a fast-forward and edits the same pull request without marking it ready](#a-later-checkpoint-pushes-a-fast-forward-and-edits-the-same-pull-request-without-marking-it-ready)

### Rule 22.4

- [A later checkpoint pushes a fast-forward and edits the same pull request without marking it ready](#a-later-checkpoint-pushes-a-fast-forward-and-edits-the-same-pull-request-without-marking-it-ready)

### Rule 22.5

- [Under auto Avoozl marks the early review pull request ready and merges it](#under-auto-avoozl-marks-the-early-review-pull-request-ready-and-merges-it)
- [Under draft the early review pull request stays a draft until a person releases it](#under-draft-the-early-review-pull-request-stays-a-draft-until-a-person-releases-it)
- [Under ready Avoozl marks the early review pull request ready and a person merges it](#under-ready-avoozl-marks-the-early-review-pull-request-ready-and-a-person-merges-it)
- [A check skipped before the pull request left draft counts as not run](#a-check-skipped-before-the-pull-request-left-draft-counts-as-not-run)

### Rule 22.6

- [Under auto Avoozl marks the early review pull request ready and merges it](#under-auto-avoozl-marks-the-early-review-pull-request-ready-and-merges-it)
- [Under draft the early review pull request stays a draft until a person releases it](#under-draft-the-early-review-pull-request-stays-a-draft-until-a-person-releases-it)
- [Under ready Avoozl marks the early review pull request ready and a person merges it](#under-ready-avoozl-marks-the-early-review-pull-request-ready-and-a-person-merges-it)
- [A check skipped before the pull request left draft counts as not run](#a-check-skipped-before-the-pull-request-left-draft-counts-as-not-run)

### Rule 22.7

- [A writer's review on the early review pull request goes to the task's worker](#a-writers-review-on-the-early-review-pull-request-goes-to-the-tasks-worker)

### Rule 23.1

- [A claim takes the run of serial leaves up to a group](#a-claim-takes-the-run-of-serial-leaves-up-to-a-group)

### Rule 23.2

- [A claim takes the run of serial leaves up to a group](#a-claim-takes-the-run-of-serial-leaves-up-to-a-group)

### Rule 23.5

- [A run takes one claim and one lease with a Member block per later member](#a-run-takes-one-claim-and-one-lease-with-a-member-block-per-later-member)
- [A resume copies the run's Member blocks](#a-resume-copies-the-runs-member-blocks)

### Rule 23.7

- [A member ticked on the done branch mid-run holds the run](#a-member-ticked-on-the-done-branch-mid-run-holds-the-run)
- [A member ticked on the done branch mid-run holds the run: no member is touched, so the run lands with every tick](#a-member-ticked-on-the-done-branch-mid-run-holds-the-run-no-member-is-touched-so-the-run-lands-with-every-tick)

### Rule 23.10

- [A blocked member with no commit shortens the run by a renewal](#a-blocked-member-with-no-commit-shortens-the-run-by-a-renewal)
