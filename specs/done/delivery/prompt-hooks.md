---
repo: self
category: Delivery
coverage: required
---

# Prompt hooks

A prompt hook is a tracker file whose text Avoozl adds to the entry it
hands a worker for one work event. A repo uses hooks to tell its workers
how it wants work started or repaired, with no change to Avoozl's own
prompts.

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
`prompts/fixtures-start.md` in its assignment's `prompt`. A worker
repairing a failed check on any task gets `prompts/fix-checks.md`, and one
resolving a conflict in `example/widget-sdk` gets
`prompts/sdk-conflicts.md`.

## Requirements

Today only lenses carry tracker text to an agent: a pass reads each lens
brief from the tracker and sends it in the `reviews` entry. A worker
that starts or repairs a task gets only Avoozl's fixed text and the
task's own text.

### Requirement PH1: Configure hooks

1. The tracker policy MUST accept `prompts`, mapping an event to the
   tracker path of its text. The events MUST be `start`,
   `repair.checks`, `repair.review`, `repair.conflict` and
   `repair.steer`. An unknown event, or a path a lens brief couldn't
   use, MUST fail to load.
2. A `repositories` destination and `tasks.<id>`, but not
   `integrations`, MUST accept `prompts` of the same shape. For each event, the task's path MUST replace its destination's,
   which MUST replace the policy's. A `null` path MUST turn that event's
   hook off at that level.

### Requirement PH2: Read approved text

1. A pass MUST read hook text from the tracker at the specs branch
   commit it read for the plan, the commit lens briefs come from, and
   never from a task branch or PR head.
2. Hooks and lens briefs MUST share one loader, which reads each path at
   most once per pass and only when an entry needs it.
3. A missing hook file, or one over 16 KiB, MUST fail the pass with an
   error that names the event and the path, as a missing lens brief does.

### Requirement PH3: Carry the text in each entry

1. An assignment a pass returns in `assignments` or sends to an external
   runner MUST carry `prompt`: the text of each hook its events select,
   in the PH1.1 event order, joined by a blank line. It MUST omit
   `prompt` when no hook applies.
2. A `dispatch` MUST select `start`. A dispatch that carries a repair
   round MUST also select that round's repair events.
3. A `repair`, and a local claim's repair returned in `assignments`,
   MUST select one event for each source kind in the round: `check` as
   `repair.checks`, `review` as `repair.review`, `conflict` as
   `repair.conflict` and `comment` as `repair.steer`.
4. `lookup`, `stop`, `publish-branch`, `open-pull` and `review` requests
   MUST carry no `prompt`.
5. `avoozl advance` text and `--json` output MUST show each assignment's
   `prompt`.
6. A pass MUST rebuild `prompt` from the current tracker commit. It MUST
   NOT store `prompt` in tracker state, start a new attempt, resend an
   accepted request or count as a changed assignment when a hook's text or
   path changes. It MUST NOT store a hook path either: an assignment's
   `destination` MUST NOT carry `prompts`.

### Requirement PH4: Hand the text to the worker

1. `docs/external-runner.md` MUST tell a runner to add `assignment.prompt`
   to the run's instructions for that request.
2. The driver skill MUST have the driver pass `prompt` to the worker
   chat verbatim with the assignment, and have the worker follow it under
   the skill's rules.
3. `docs/github-workflow.md` MUST document `prompts`, its events, the
   override rule and the size limit, and say that hooks inform and
   don't enforce.

## Design

### D1 Instructions, not checks

A lens is a gate: it reports a required status. A hook only adds
instructions. No check reads a hook, and Avoozl never tests whether a
worker followed one. A repo that needs a rule enforced writes a check or
a lens.

### D2 Events from the code

Each event is a worker request the pass already makes.

| Event | Request | Source |
| --- | --- | --- |
| `start` | `dispatch`, or a local claim in `assignments` | new, retried, resumed or replaced attempt |
| `repair.checks` | `repair` | source kind `check` |
| `repair.review` | `repair` | source kind `review`, including a lens `changes` |
| `repair.conflict` | `repair` | source kind `conflict` |
| `repair.steer` | `repair` | source kind `comment` |

A stacked start is a `dispatch` with `stack`, so it gets `start`. A
stacked PR's conflict round is a `repair` whose source kind is
`conflict`, so it gets `repair.conflict`. The pass's own stack rebase
and GitHub's rebase after the bottom merges have no worker. Landing, auto-merge, base updates, spec PR updates,
the gate and publication have no worker and get no hook. A `stop` keeps
its fixed text: commit, push and end. A lens reviewer gets its brief.

### D3 Approved text only

The tracker's specs branch takes changes only through PRs that pass its
checks and lenses, so a worker that edits a hook file in its own PR
changes nothing until that PR lands.

### D4 Replace per event

A task's or destination's path for an event replaces the level above, as
a task's lens list replaces its destination's. Replacing keeps one text
per event, and a repo that wants both texts puts them in one file.

### D5 The next entry uses new text

A revision that changes a hook file or path changes only the entries
built after it. It doesn't reopen a task, start an attempt or resend a
request. A local claim's assignment shows the current text on each pass,
since it is rebuilt each pass like `commentRule`. `prompt` is set on the
copy sent with `dispatch` or `repair` and on the local claim's entry in
`assignments`. It is never set on `attempt.assignment`.

### D6 Shared loader

The pass's lens brief cache becomes one tracker text loader keyed by
path, which both lenses and hooks call with their own error text. The
policy checks hook paths with the lens path rule. The 16 KiB limit keeps
a runner request and a chat brief small. A bad file fails the pass as a
bad lens brief does, so the owner sees one error and fixes the tracker.

## Tasks

- [x] `ph-work` Add prompt hooks (**PARALLEL**)
  - [x] `ph-docs` Document prompt hooks [PH1.1, PH1.2, PH2.3, PH4.1, PH4.2, PH4.3] (§D1, §D2, §D4)
    - `docs/github-workflow.md` lists `prompts`, its five events, the
      replace rule, `null`, the 16 KiB limit and that hooks don't
      enforce.
    - `docs/external-runner.md` lists `assignment.prompt` and says the
      run adds it to its instructions.
    - The driver skill passes `prompt` verbatim to the worker chat.
  - [x] `ph-code` Build prompt hooks
    - [x] `ph-policy` Parse prompts and their overrides [PH1.1, PH1.2] (§D4, §D6)
      - A policy with an unknown event or a `..` path fails to load.
      - A task's `start` path replaces its destination's, and `null`
        turns the policy's hook off for that task.
      - `prompts` under `integrations` fails to load.
      - A claim on a destination with `prompts` saves its state comment,
        and the comment holds no hook path.
    - [x] `ph-entries` Load hook text into each worker entry [PH2.1, PH2.2, PH2.3, PH3.1, PH3.2, PH3.3, PH3.4, PH3.5, PH3.6] (§D2, §D3, §D5, §D6)
      - A `dispatch` carries the `start` text read at the tracker commit,
        and a hook file changed only on a task branch has no effect.
      - A repair round with a failed check and a steer carries the
        `repair.checks` text, a blank line, then the `repair.steer` text.
      - `stop` and `review` requests carry no `prompt`.
      - `avoozl advance` text and `--json` show a local claim's `prompt`.
      - A missing or oversized hook file fails the pass, naming the event
        and path.
      - A changed hook file gives the next entry the new text with no new
        attempt, no resent request and no `prompt` in tracker state.
      - Lens briefs load through the same loader and keep their error.
