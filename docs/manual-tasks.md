# Manual tasks

A manual task is a step only a person does, such as a team review before a
cutover. See [Manual tasks](github-workflow.md#4-manual-tasks) for the tag and
what lint refuses.

```markdown [tasks.md]
- [ ] `team-review` Review with the team (**MANUAL**)
  - The team agreed the results are good enough to cut over
```

## Running a manual task

No agent ever runs a manual task: it is never ready, checked, reviewed or
merged. Until its blockers finish it is in **Blocked or waiting**. Then it
waits in **Needs you** with **Open task to mark done**. Its dependents wait on
it like on any task.

The task's drawer shows its acceptance and **Mark done**. The dialog takes one
of three outcomes:

- **Done** releases the dependents.
- **Skipped** releases the dependents and stays shown as skipped.
- **Refused** is a no-go for a go/no-go step. The task shows **Refused** and
  sits as Blocked in Needs you, its dependents stay held, and Flow does not
  count it as finished.

**Reopen** undoes any of the three, and the dependents wait again. Mark
done and Reopen are in the page, at the command line, and in `plans_control`
(actions `task_done` and `task_reopen`).

```sh
avoozl task done TASK --skipped
avoozl task reopen TASK
```

## Recording approval before Done

A machine can run a command before Avoozl records **Done**. This lets an
external workflow materialize the approval state that dependent tasks need.
Set it in this machine's `~/.config/avoozl/config.json`. The command runs on
the host, outside any sandbox, so a repository's `.avoozl.json` that sets
`manualTasks` is refused.

```json
{
  "manualTasks": {
    "beforeDone": {
      "run": [
        "./tools/record-approval"
      ],
      "timeoutSeconds": 120
    }
  }
}
```

Avoozl runs the command from the workspace root without a shell and appends
the task ID as its last argument. It also sets `AVOOZL_TASK` and
`AVOOZL_WORKSPACE`. The workspace tick stays locked until the command exits,
so dependent tasks remain held. If a tick is running when you mark the task
done, Avoozl says so and records nothing; mark it done again in a moment.
Without the command, **Done** is recorded at once.

An exit code of zero records **Done** and releases the dependents. A nonzero
exit leaves the manual task open and shows the failure. **Skipped** and
**Refused** do not run the command.

The command must be safe to retry because it can finish before Avoozl records
the task outcome.

Flow counts a manual task's time from its last blocker's finish to **Mark
done** as waiting on a person, and leaves it out of the first-pass rate.
