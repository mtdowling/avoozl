---
repo: self
category: Delivery
---

# Stop in-flight tasks that gain a prerequisite

When an approved spec revision gives a claimed task a prerequisite that
hasn't landed, Avoozl stops the task's worker, keeps its pushed work on the
task branch and holds its PR. Once the prerequisite lands, the task resumes
on a fresh claim on the same branch.

```markdown
- [ ] `union-work` Build the union mapping (**PARALLEL**)
  - [ ] `union-docs` Document the mapping
    - The guide shows both variants.
  - [ ] `union-build` Build and test the mapping
    - [ ] `union-cache` Include the [cache design](union-cache.md)
    - [ ] `union-fixtures` Generate fixtures
      - Each fixture decodes with the cached mapping.
```

Alice's worker is building `union-fixtures` on
`avoozl/union-mapping/union-fixtures` under claim generation 2, with PR
#34 open. She merges a spec revision that adds the `union-cache` inclusion
above it. On that push the gate posts `pending` on PR #34's head. The next
writing pass turns off the PR's auto-merge and sends the worker one stop
request naming the child spec's tasks. The worker pushes its last commit
and stops. `union-docs` keeps running. When the child's tasks land, a pass
releases generation 2, claims generation 3 on the same branch and starts a
new attempt from PR #34's head.

## Requirements

A pass assigns a task only once every prerequisite has a verified landing,
and the assignment records those landings. A later revision can add a
prerequisite to a claimed task, or reopen the landing of one it already
had. A pass then shows the task on a `prerequisites` row and doesn't land
its PR, but its worker keeps building, repairs and branch updates
continue, and the PR's gate tag doesn't match the row.

### Requirement IF1: Find held tasks

1. A task MUST be held when it has a current claim with an attempt, no
   verified landing, and at least one prerequisite in the approved plan
   without a verified landing. Those prerequisites are its waiting tasks.
   A prerequisite whose open PR is below the task's PR in its stack under
   SK6.2 of the stacks spec is not a waiting task.
2. A task whose prerequisites all have verified landings MUST NOT be held.
   A task with no claim MUST wait on `prerequisites` as before, with no
   stop request.
3. A writing pass MUST record the hold on the task's state as the waiting
   task IDs and the time it began, which IS3 of the issue-state spec
   allows. It MUST edit the state comment only when the set of waiting
   tasks changes.
4. Every pass MUST derive the hold from the approved plan and the stored
   landings, so a read-only pass, including the gate workflow's pass on
   the push that merges the revision, sees it before any writing pass
   records it.

### Requirement IF2: Stop the worker

1. When a held task's attempt has a running run, a writing pass that
   controls the attempt MUST send it one stop request per hold, through
   the path CS7.3 of the comment-steering spec uses: a host `stop` request
   for a remote run, and a line on the task's row for a laptop session.
2. The `stop` request MUST carry `reason` set to `prerequisite` and the
   waiting task IDs. A stop by command MUST carry `reason` set to
   `command`.
3. The request MUST tell the worker to commit its work, push it to the
   assigned branch by name with no force push, then stop and keep its
   branch and PR. A worker that can't push MUST say why in its reply's
   `detail`, which the row shows.
4. The claim MUST stay current while the hold lasts, so the worker's check
   before pushing still finds its generation.
5. An attempt with no run, such as an adopted PR with no session, MUST get
   no request. Its row MUST name the PR author.

### Requirement IF3: Hold the PR

1. A pass MUST NOT dispatch, repair, update the branch of, request lens
   reviews for, or land a held task. A `steer` handled during the hold
   MUST wait for the new attempt, as CS7.4 of the comment-steering spec
   requires for a stop.
2. A writing pass that controls the attempt MUST turn auto-merge off on
   the task PR, as BU7.1 of the base-updates spec requires. It MUST NOT
   mark the PR draft or close it.
3. The held task's row MUST be `prerequisites`, name the waiting tasks,
   and carry the open task PR's head and URL.
4. The gate MUST post `pending` on that head, with a reason naming the
   waiting tasks and the tag `[pass: prerequisites]`.
5. A task PR that merged after the revision's approval while its task was
   held MUST NOT count as a landing. Its row MUST be `conflict`, naming
   the PR and the waiting tasks.

### Requirement IF4: Resume on a fresh claim

1. A pass MUST end a hold only when every waiting task has a verified
   landing and the held attempt no longer works: a `lookup` reports that
   its run ended its turn or is gone, or the laptop session that owns it
   dropped the attempt.
2. While a run still works after its waiting tasks landed, the row MUST
   stay `prerequisites` and say it waits for the worker to stop.
3. Ending a hold, a writing pass MUST release the held claim with reason
   `held` and claim the next generation under the usual claim rules. A
   `held` release MUST count from any writer, as a `revised` one does.
4. The new claim MUST keep the task's branch and open PR. Its assignment
   MUST keep the old `start`, set `existingHead` to the branch head and
   list the verified commits of every prerequisite.
5. Before the new attempt builds, the branch MUST receive the destination
   base by the base-updates spec's merge update. A pass or worker MUST NOT
   force push or rebase the branch, except a stacked PR under SK6.5 of the
   stacks spec.
6. Every commit pushed under the old generation MUST stay on the branch
   and in the task PR.
7. A held task also stopped by command MUST stay paused after its waiting
   tasks land, until a `resume`. A `resume` during a hold MUST leave the
   task held.

### Requirement IF5: Leave other tasks running

1. A revision MUST NOT stop, hold or release a task whose prerequisites all
   have verified landings. That covers tasks above the inclusion and tasks
   beside it in a `(**PARALLEL**)` group.
2. A hold MUST NOT pause the spec or any other task.

### Requirement IF6: Bounded calls

1. Every GitHub read and write MUST go through Avoozl's GitHub layer.
2. A pass MUST add at most one PR read per held task with a claim, and none
   when it already read that PR.
3. A pass MUST make at most one host `stop` call per hold, one auto-merge
   change per held PR, and, when a hold ends, one release and one claim
   comment. The hold record MUST ride on the state comment edit the pass
   already makes.

## Design

### D1 The claim marks the change

Avoozl assigns a task only after every prerequisite landed, and the
assignment lists those landings. A claimed task with an unverified
prerequisite therefore means the plan or a landing changed after the
claim. The pass finds that from the current plan and stored landings
alone, with no diff of the old revision, and it covers an added
inclusion, an added prerequisite and a reopened landing alike.

### D2 Park, then claim again

During the hold the claim stays parked, so the stopping worker can still
push to the branch it was given. Ending the hold releases that claim and
takes the next generation. A run that missed the stop then finds a changed
claim before it pushes, and the PR binds to the new claim by its branch.
The branch, its commits and the PR carry over, so nothing is lost and
nothing needs a force push. The base update brings the prerequisites'
commits into the branch the same way any behind PR gets them.

Waiting for the run to stop before the release keeps a slow worker's last
push inside the old generation, where it still counts.

### D3 Pending, not draft

A hold moves on its own once its waiting tasks land, so the gate posts
`pending`, as for any `prerequisites` row, and not `failure`. With the gate
required, a pending head can't merge, and with auto-merge off GitHub won't
merge it when it turns green. Marking the PR draft would add a write to
undo later and change what reviewers see, for no extra safety.

### D4 Why the stop names its reason

A command stop waits for a person, and a prerequisite stop waits for other
tasks. A runner shows the worker which one it is, and the worker can say
on the PR what it waits for. The reason and task IDs are enum values and
IDs, so the request still carries no free text.

### D5 Calls per pass

| Read or write | Calls |
| --- | --- |
| Task PR of a held task | 0 or 1 read per pass |
| Host `stop` | 1 per hold |
| Auto-merge off | 1 per held PR with it on |
| Hold record | 0 added, in the state comment edit |
| Release and claim | 2 comments when a hold ends |

### D6 Test plan

Each case runs a pass over an isolated fixture: a fake GitHub, a fake host
and a compiled plan, as the existing epic tests do. The fixture approves a
revision that adds an inclusion above a claimed task.

| Case | Expected |
| --- | --- |
| Claimed, running, new prerequisite | 1 `stop`, row `prerequisites` |
| Second pass during the hold | no new `stop`, no comment edit |
| Gate on the revision push | `pending`, `[pass: prerequisites]` |
| Held PR with auto-merge on | auto-merge off, PR stays ready |
| Repair, steer, base update | none sent while held |
| Adopted PR, no session | no `stop`, row names the author |
| GitHub merged a held PR | row `conflict` |
| Prerequisite lands, run working | row waits for the stop |
| Prerequisite lands, run ended | release, claim n+1, same branch |
| Held and stopped by command | paused until `resume` |
| Task above the inclusion | keeps its claim and lands |
| Unclaimed task below it | waits, no `stop` |
| Prerequisite landing reopened | dependent claimed task held |

## Tasks

- [x] `if-build` Hold and resume claimed tasks that gain a prerequisite (**PARALLEL**)
  - [x] `if-flow` Hold a task, then resume it
    - [x] `if-hold` Hold a claimed task and stop its worker [IF1.1, IF1.2, IF1.3, IF1.4, IF2.1, IF2.2, IF2.3, IF2.4, IF2.5, IF3.1, IF3.2, IF3.3, IF3.4, IF3.5, IF6.1, IF6.2, IF6.3] (§D1, §D3, §D4, §D5, §D6)
      - A revision that adds an inclusion above a claimed, running task
        gives it a `prerequisites` row naming the child's tasks and one
        host `stop` request with `reason` `prerequisite`.
      - A laptop session's row tells it to commit, push to its branch and
        stop. A second pass sends no request and edits no comment.
      - The gate's read-only pass on the revision push posts `pending` on
        the PR head with `[pass: prerequisites]`.
      - A writing pass turns auto-merge off and leaves the PR ready.
      - A held task gets no repair, steer, base update, lens request or
        landing, and its claim stays current.
      - An adopted PR with no session gets no request, and its row names
        the PR author.
      - A held PR that GitHub merged gives a `conflict` row and no
        landing.
      - A command stop's request carries `reason` `command`.
    - [x] `if-resume` Resume a held task on a fresh claim [IF4.1, IF4.2, IF4.3, IF4.4, IF4.5, IF4.6, IF4.7] (§D2, §D6)
      - After the waiting tasks land and `lookup` reports the run ended, a
        pass posts a `held` release and claims the next generation.
      - The new assignment names the same branch, the old `start`, the
        branch head as `existingHead` and the prerequisites' commits.
      - The branch gets the base by merge update, and every commit pushed
        before the hold is still in the PR. No ref moves backward.
      - A run still working keeps the row on `prerequisites` and gets no
        release.
      - A `held` release posted by another writer counts.
      - A task held and stopped by command stays paused until `resume`.
  - [x] `if-keep` Pin the tasks a revision leaves running [IF5.1, IF5.2] (§D6)
    - After a revision adds an inclusion, a claimed task above it keeps
      its claim, gets no `stop` and lands.
    - A claimed task beside the inclusion in a `(**PARALLEL**)` group keeps
      running.
    - An unclaimed task below the inclusion waits on `prerequisites` with
      no request, and the spec isn't paused.
  - [x] `if-docs` Document held tasks [IF1.1, IF2.2, IF2.3, IF3.4, IF4.3] (§D2, §D4)
    - `docs/github-workflow.md` says a revision that gives a claimed task
      an unlanded prerequisite stops its worker and holds its PR, and how
      the task resumes on a fresh claim.
    - `docs/external-runner.md` lists the `stop` request's `reason` and
      waiting task IDs.
    - The driver skill's **Add a missing design** says Avoozl stops the
      worker, and no longer tells the driver to stop it by hand.
