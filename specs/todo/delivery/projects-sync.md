---
repo: self
category: Delivery
coverage: required
---

# Show spec issues and task PRs on GitHub Projects

A tracker can name GitHub Projects boards, and each writing pass keeps the
spec issues and task PRs on them current. A board shows each item's
status, each spec's progress and the epic each task PR belongs to.

```json
{
  "projects": {
    "board": "https://github.com/users/alice/projects/4",
    "epics": {
      "union-mapping": "https://github.com/orgs/example/projects/9"
    }
  }
}
```

Alice's tracker names a shared board for every spec and a second board for
the `union-mapping` epic. When a pass claims `union-fixtures`, the
`union-mapping` spec issue moves to `In progress` on both boards. When
the worker opens PR #34, the next pass adds it with `Epic` set to
`union-mapping`. While its checks run it shows `In review`. Once the pass
verifies its landing, the PR shows `Done` and the spec issue's `Progress`
reads `2/5`.

## Requirements

Avoozl keeps a spec's state in its spec issue and state comments, and a
task's work in its task PR. Neither shows on a board, so a team that plans
in GitHub Projects tracks Avoozl's work by hand.

### Requirement PJ1: Turn sync on per tracker

1. The tracker policy MUST accept `projects`, an object with `board`, the
   URL of one user or organization project, and optional `epics`, which
   maps a root epic's name to another project URL. A policy MUST refuse
   any other key, a URL that doesn't name a project, and an `epics` key
   that isn't a root epic name.
2. A policy without `projects` MUST make no Projects call, in a pass, in
   `status` or in `setup`.
3. Two trackers MUST be able to name the same `board`.

### Requirement PJ2: Choose what each board holds

1. The `board` MUST hold the spec issue of each spec a writing pass
   drives, and each task PR bound to one of its tasks. A spec that no
   pass drives after sync is turned on MUST NOT be added.
2. An `epics` board MUST hold the epic's spec issues, its included child
   specs' issues among them, and the task PRs of all those specs.
3. An item on several boards MUST get the same field values on each.
4. Avoozl MUST NOT add any other issue or PR, or remove an item.

### Requirement PJ3: Set the fields

1. Each item MUST carry `Status`, a single select. A task PR's `Status`
   MUST be `In progress` while its row is `running`, `dispatch`, `repair`
   or `early`; `In review` while its row is `checks`, `base-update`,
   `queued`, `landing`, `review`, `human-review` or `human-merge`;
   `Blocked` while its row is `conflict`, `configuration` or `held` or its
   task is stopped; and `Done` once the pass verifies its landing.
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
5. A read-only pass and a paused pass MUST make no Projects write.
6. A Projects error MUST NOT stop a claim, dispatch or landing. The pass
   MUST report a `projects` warning in `status`, keep the stored values,
   and retry that board no sooner than an hour later.

### Requirement PJ5: Leave a board's settings alone

1. A pass MUST NOT create or change a project, field, option, view,
   workflow or visibility.
2. When a board lacks `Status`, `Progress`, `Epic` or a `Status` option
   from PJ3, the pass MUST skip the missing value and report a `projects`
   warning naming it.

### Requirement PJ6: Set up a board

1. `avoozl projects setup --repo OWNER/TRACKER` MUST report, for each
   board in the policy, its owner, visibility, item count, missing fields
   and options, and the built-in workflows it can read that set `Status`.
2. When the token lacks the `project` scope, setup MUST name the scope
   and `gh auth refresh -s project`, and make no other call.
3. `--create OWNER` MUST offer to create a board titled after the tracker
   or, with `--epic EPIC`, after the epic, and then print the policy line
   that names it. Setup MUST NOT edit the policy.
4. Setup MUST offer to add each missing field and option, and two views:
   `Specs`, a table of issues, and `Task PRs`, a board of PRs with
   `Status` columns grouped by `Epic`.
5. Each create or add in PJ6.3 and PJ6.4 MUST name the owner, board and
   change and ask in the terminal. `--yes` MUST skip only that question.
   Without a terminal, setup MUST change nothing and print the command to
   run.
6. Setup MUST NOT change a board's visibility. A board it creates that
   GitHub reports public MUST be named in a warning that tells a person to
   make it private in the board's settings.
7. Setup MUST warn when a public board would hold items from a private
   repository, and when a board holds more than 45,000 items.

### Requirement PJ7: Check the calls live

1. A script MUST run, against a throwaway private board and a scratch
   repository, every call PJ3 to PJ6 use, and record: the board's
   visibility after create; whether a PR can be a sub-issue; whether a
   view can group by a text field; whether 20 aliased mutations in one
   request succeed and how GitHub counts them against its content limit;
   whether adding a `Status` option keeps existing values; whether the API
   reads which built-in workflows are on; and whether the board accepts an
   issue from another owner.
2. When an answer differs from §D2, the task MUST change the design and
   the requirement it affects in the same PR.

### Requirement PJ8: Sync this repository and Nupp

1. The `mtdowling/avoozl` tracker policy MUST turn sync on with a shared
   board owned by the user `mtdowling`.
2. The `nupp-lang/nupp` tracker policy on `core-dev` MUST turn sync on
   with a shared board owned by the organization `nupp-lang`.
3. A writing pass in each tracker MUST set `Status` on a real spec issue,
   and a check MUST show it.

## Design

### D1 One field set, written from stored state

The pass already decides each task's row and each spec's landings, and
already edits a state comment when those change. Storing the item IDs and
last values beside them makes a board write a side effect of a row change
with no extra read of the board. A board that a person edits by hand keeps
that edit until the item's next change.

`Progress` and `Epic` are text so that a new epic needs no new option,
which would be a field change only a person makes. GitHub's own
`Sub-issues progress` and `Parent issue` fields can't hold these values:
an epic's tasks are checklist lines, not issues, and the sub-issue API
takes only issues.

### D2 What GitHub allows

These answers come from GitHub's documentation and PJ7 checks them live.

| Question | Answer |
| --- | --- |
| Scope | `project` to write, `read:project` to read |
| Items per board | 50,000, archived ones included |
| Fields per board | 50, built-in ones included |
| PR as sub-issue | No: sub-issues take issues |
| Field types | text, number, date, single select, iteration |
| Views by API | Yes, REST, with `group_by` and board columns |
| Visibility on create | Not an input; read `public` after |
| Items from several repositories | Yes |
| Default workflows | Closed and merged items set `Done` |

The two default workflows mark a merged task PR `Done` before the pass
verifies its landing. The pass then writes its own value on the next row
change. Setup names them so a person can turn them off.

### D3 Calls

Each mutation request costs 5 points of GitHub's secondary limit and each
read 1. A pass with a change for a board reads its field IDs once, then
sends its new items and then its field values in requests of up to 20
mutations each.

| Event, per board | Mutations |
| --- | --- |
| Spec issue added | 1, then 3 values |
| Task PR added | 1, then 2 values |
| Task PR `Status` changes | 1 |
| Task lands | 2: PR `Done`, spec `Progress` |

An epic of 10 tasks on one board makes about 75 mutations over its life,
spread over the passes that change something.

### D4 Person-only setup

Creating a board, field, option or view changes a project's settings.
That is a high-risk job, so setup asks in the terminal, as the gate's
`--require` does, and the epic skill tells agents not to run it. Avoozl
never sets visibility, so a board is private unless its owner makes it
public.

### D5 Boards for this repository and Nupp

`mtdowling/avoozl` uses a board owned by the user `mtdowling`, and
`nupp-lang/nupp` one owned by the organization `nupp-lang`, so each board
lives with the repository it tracks. The Nupp policy lives on `core-dev`
in `nupp-lang/nupp`, outside this tracker's destinations, so its change is
a manual task whose evidence is the merged Nupp PR.

### D6 Order

The longest chain has five tasks: the live proof, the pass code, a
person's board setup, the policy that turns sync on, and the live check.
Each needs the one before it, since the policy is safe to merge only once
the board has its fields and a live check needs a pass with sync on.

### D7 Test plan

Each case runs a pass over an isolated fixture with a fake GitHub and a
compiled plan.

| Case | Expected |
| --- | --- |
| No `projects` | no Projects call anywhere |
| Unknown key or bad URL | policy error |
| First claim | spec issue added, `Todo` then `In progress` |
| Task PR opened | PR added with `Epic`, `In progress` |
| Checks run | one write, `In review` |
| Second pass, same rows | no Projects call |
| Landing verified | PR `Done`, spec `Progress` advances |
| Board and epic board | same values on both |
| Board lacks `Epic` | other values written, warning |
| Projects error | landing goes on, warning, retry in an hour |
| Paused or read-only | no Projects write |
| Setup without `project` scope | names the scope, no other call |
| Setup without a terminal | no change, prints the command |

## Tasks

- [ ] `pj-start` Check the calls and read the policy (**PARALLEL**)
  - [ ] `pj-proof` Check the Projects calls live [PJ7.1, PJ7.2] (§D2, §D3)
    - `scripts/projects-proof.ts --owner LOGIN --repo OWNER/SCRATCH` asks
      in the terminal, creates a private throwaway board, runs the calls
      and prints each PJ7.1 answer. It deletes nothing and prints the
      board URL.
    - The PR body shows the output and the GitHub docs each answer
      matches.
  - [ ] `pj-policy` Read the `projects` policy [PJ1.1, PJ1.2, PJ1.3] (§D7)
    - A policy with `board` and `epics` loads, and an unknown key, a
      non-project URL or an unknown epic fails to load.
    - A fixture with no `projects` makes no Projects call in a pass,
      `status` or `setup`.
- [ ] `pj-build` Build Projects sync (**PARALLEL**)
  - [ ] `pj-docs` Document Projects sync [PJ1.1, PJ2.1, PJ2.2, PJ3.1, PJ3.2, PJ6.1, PJ6.5] (§D1, §D2, §D4)
    - `docs/github-workflow.md` describes `projects`, what each board
      holds, the field values and setup, and links to GitHub's docs.
    - The epic skill tells agents not to run `projects setup` with
      `--create` or `--yes`.
  - [ ] `pj-sync` Keep items current [PJ2.1, PJ2.2, PJ2.3, PJ2.4, PJ3.1, PJ3.2, PJ3.3, PJ3.4, PJ3.5, PJ3.6, PJ4.1, PJ4.2, PJ4.3, PJ4.4, PJ4.5, PJ4.6, PJ5.1, PJ5.2] (§D1, §D3, §D7)
    - The §D7 pass cases pass, each counting the fake GitHub's calls.
    - A rebuilt task PR's old item gets no write.
  - [ ] `pj-setup` Add `projects setup` [PJ6.1, PJ6.2, PJ6.3, PJ6.4, PJ6.5, PJ6.6, PJ6.7] (§D2, §D4, §D7)
    - Setup reports a board's owner, visibility, item count, missing
      fields and options, and its `Status` workflows.
    - Without the `project` scope it names the scope and makes no other
      call. Without a terminal it changes nothing.
    - `--create` asks, then creates and prints the policy line, and a
      created public board gives the warning.
- [ ] `pj-on` Turn sync on for this repository and Nupp (**PARALLEL**)
  - [ ] `pj-avoozl` Sync this repository
    - [ ] `pj-avoozl-board` Set up the `mtdowling/avoozl` board (**MANUAL**)
      - A person runs `avoozl projects setup --repo mtdowling/avoozl`,
        names or creates a private board owned by `mtdowling`, and
        confirms each field, option and view.
    - [ ] `pj-avoozl-policy` Turn sync on in this tracker [PJ8.1] (§D5)
      - `.github/avoozl-toolkit.json` names the board, and
        `avoozl projects setup` reports no missing field or option.
  - [ ] `pj-nupp` Sync Nupp [PJ8.2] (§D5) (**MANUAL**)
    - A person runs `avoozl projects setup --repo nupp-lang/nupp`, names or
      creates a private board owned by `nupp-lang`, and confirms each
      field, option and view.
    - A merged `nupp-lang/nupp` PR into `core-dev` adds `projects` to its
      `.github/avoozl-toolkit.json`.
- [ ] `pj-live` Show a live Status in both trackers [PJ8.3] (§D5, §D6)
  - `scripts/projects-check.ts --repo OWNER/TRACKER` reads each board and
    prints each spec issue's `Status` beside the pass's value, and exits 1
    on a difference.
  - The PR body shows it passing for `mtdowling/avoozl` and
    `nupp-lang/nupp`, each with a spec issue whose `Status` a pass set.
