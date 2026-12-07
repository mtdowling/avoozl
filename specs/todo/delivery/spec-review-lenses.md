---
repo: self
category: Delivery
coverage: required
---

# Let lenses approve specs

A team that trusts its lenses can let the PRs that change an approved
epic's specs land on lenses and checks alone. Set `specReview` to `lenses`
on the destination that carries the specs, and Avoozl stops holding those
PRs for a person. With `unattended`, an epic can then run from its first
merged spec to its last task with no one in the loop.

```json
{
  "repositories": {
    "plans": {
      "repository": "example/sdk-plans",
      "base": "main",
      "checks": [
        "docs"
      ],
      "lenses": [
        "design-adversary"
      ],
      "checkSources": {
        "avoozl/lens/design-adversary": {
          "creator": "example-lens-bot"
        }
      },
      "reviews": 0,
      "landing": "auto",
      "specReview": "lenses"
    }
  },
  "tasks": {
    "widget-plan": {
      "specReview": "human"
    }
  }
}
```

Alice's epic has an authoring task, `widget-designs`, that writes the
component design specs. Its PR passes `docs` and `design-adversary`, and
`advance --land '*'` merges it with no approval. The design specs' tasks
start on the next pass. `widget-plan` sets `specReview` back to `human`,
so its PR still waits for Alice to approve it.

Later, a worker reports that the widget cache needs a design no spec has.
The driver opens a spec PR, `spec/widget-cache`, that adds the
`widget-cache` design and a task in Alice's epic that links it. Because
`plans` is the tracker's specs destination, the pass reviews the spec PR
with `design-adversary`, and `advance --land '*'` merges it once `docs` and
the lens pass. A spec PR that adds a new root epic, removes a
`(**MANUAL**)` gate or rewrites a landed task still waits for a person.

## Requirements

Today [an authoring PR always needs a person](../../done/delivery/spec-review.md)
(SR2.1), and only a person merges a spec PR. That keeps an agent-written
spec from running unread, but a team that has chosen to let agents design
and build without review must still approve every generated spec and every
revision by hand. A team that drives a throwaway epic every night to
measure the loop can't run it at all without someone awake.

### Requirement SL1: Choose who approves generated specs

1. A repository destination and `tasks.<id>` MUST accept `specReview`,
   with the values `human` and `lenses`. Any other value MUST fail to load
   the policy. The default MUST be `human`.
2. A task's `specReview` MUST replace its destination's, as its other
   `tasks.<id>` settings do.
3. `specReview: "lenses"` MUST fail to load the policy where the task or
   destination it applies to runs no lens.
4. An `integrations` entry MUST NOT accept `specReview`.
5. `specReview: "lenses"` MUST fail to load the policy where a lens it
   relies on has no `checkSources` entry, so only the named app or
   creator can post that lens's verdict.

### Requirement SL2: Land an authoring PR without a person

1. With `specReview: "lenses"`, an authoring PR MUST land under its
   destination's `checks`, `lenses`, `reviews` and `landing` alone, as an
   ordinary task PR does. SR2.1 to SR2.4 of the spec-review spec MUST NOT
   apply to it. BU6.3 of the base-updates spec still applies, so the pass
   merges the PR itself, or on a merge queue base adds it as MQ3.2 of the
   merge-queue spec says.
2. The newest `CHANGES_REQUESTED` review on the PR head from someone
   other than the PR author MUST still hold it until that reviewer clears
   it.
3. With `specReview: "human"`, every SR2 requirement MUST hold unchanged.
4. A change to `specReview` MUST apply from the next pass. A PR that
   landed under `lenses` MUST still verify after the change, including on
   a pass with no stored state.
5. `specReview` MUST NOT change how a root epic is approved, or which
   tasks a pass may stack or join into a set.
6. While any destination or task sets `specReview: "lenses"`, a task PR
   that changes the tracker's policy file or a lens brief MUST land only
   with a human sign-off, as SR2.1 requires of an authoring PR.

### Requirement SL3: Show specs approved without a person

1. The landing receipt of an authoring task that landed under
   `specReview: "lenses"` MUST record `specReview: "lenses"`.
2. Its `done` row MUST say that lenses approved the specs it names.
3. While such a PR waits, its row's next action MUST say that the PR will
   approve the specs it names without a person.
4. A writing pass MUST comment once on a PR it lands under
   `specReview: "lenses"`, naming the specs it approved and the lenses and
   checks that passed.
5. `avoozl status` and `avoozl setup` MUST print one warning on each run
   for each destination or task that sets `specReview: "lenses"`.
6. A spec PR landed under SL4 MUST get the SL3.4 comment, and its spec
   issue's approval line MUST say that lenses approved the PR.

### Requirement SL4: Land spec revisions on lenses

1. When the tracker's specs destination sets `specReview: "lenses"`, a
   pass MUST request one review from each of that destination's lenses
   for each open spec PR it watches that revises an approved epic, on the
   PR's current head.
2. A spec PR revises an approved epic only when every spec it changes
   belongs to the same approved epic, each spec it adds is linked from a
   task the PR adds or changes in a spec of that epic already on the
   base, and each task link the PR adds or changes points at a spec the
   PR adds or one already in that epic. An added spec linked only from
   another added spec doesn't qualify. Any other spec PR MUST keep waiting
   for a person, as it does today.
3. A revision MUST still keep waiting for a person when, compared with
   its base, its head removes a `(**MANUAL**)` task or its marker, changes
   a manual task's title or acceptance, leaves a task that `avoozl
   validate` lists as requiring a manual task no longer requiring it,
   changes the title or acceptance of a landed task, unticks a task, or
   changes the tracker's policy file or a lens brief.
4. Such a spec PR MUST land under the specs destination's `checks`,
   `lenses`, `reviews` and `landing` when `avoozl validate` reports no
   error for the epic the PR changes on its head, and each lens approved
   that head or carried its approval to it as BU10 of the base-updates
   spec does for a task PR. A lens review MUST NOT otherwise count toward
   a later head.
5. The newest `CHANGES_REQUESTED` review on the PR head from someone
   other than the PR author MUST still hold it until that reviewer clears
   it.
6. The merged revision MUST apply exactly as a person's merge does.
7. `reviewRounds` MUST cap a spec PR's failed lens rounds as it caps a
   task's. At the cap the pass MUST hold the PR with a `review-cap` row
   and request no more reviews until the driver posts a `steer` on the PR
   or accepts the verdict with `avoozl review spec#NUMBER`.

## Design

### D1 Policy

`specReview` joins the repository keys and the `tasks.<id>` keys in
`src/policy.ts`. `target` resolves it like `landing`, so a task's value
replaces its destination's. The policy reader checks the resolved lens
list of each destination and task with `lenses`, and the destination's
`checkSources` entry for each of those lenses, so a policy that would let
a spec land with no reviewer, or on a verdict anyone could post, fails to
load. The `integrations` reader keeps its own key list, which leaves
`specReview` out.

### D2 Landing

`signed` in `src/pass.ts` already lets every task without `authors` land
on its policy. It also returns `true` when the target's `specReview` is
`lenses`. For a merged PR it also returns `true` when the runner merged
it and the merged head carries a `success` status, created before the
merge, for each lens the destination names, from the source
`checkSources` names. Under `human` the runner never merges an unsigned
authoring PR, so only a lens landing matches, and the landing still
verifies after the setting goes back to `human` on a pass with no stored
state. The `human-review` row and the `conflict` row for an unsigned
merge then never appear for a lens landing, while the existing checks,
lenses, reviews and requested-changes rules still decide it. Stacks and
sets keep excluding authoring tasks, since each generated spec should land
in a PR of its own.

While any target sets `lenses`, `signed` also applies the human sign-off
to a task PR whose changed files include the tracker's policy file or a
lens brief, so no lens-landed PR can weaken the rules lenses land under.

### D3 Receipts and notices

`receipt` in `src/integration.ts` adds `specReview: "lenses"` when the
task's PR landed that way. The `done` row reads `Verified merge. Lenses
approved SPECS.` The waiting row's action names the specs it will approve
without a person. The landing comment uses the same once-per-PR notice
other landing comments use, for an authoring PR and for a spec PR landed
under SL4. For that spec PR, `revisionText` in `src/checklist.ts` writes
`Approved by #N on lenses` in the spec issue. `status` and `setup` read
the policy and print one warning per destination or task with `lenses`
on each run.

### D4 What stays human

A spec PR that adds a root epic, links a spec outside its epic, changes
two epics, removes a `(**MANUAL**)` gate, rewrites a landed task or
changes the policy file or a lens brief keeps the team's branch rules and
waits for a person. A root epic still starts only from a merged spec. A
`(**MANUAL**)` task still needs a person. A hold window that keeps a
passing PR open before it lands is out of scope.

Lenses are only as strong as whoever can post their statuses and edit
their briefs. SL1.5 pins each lens status to its `checkSources` source,
and SL2.6 and SL4.3 keep the policy file and the briefs behind a person,
but a token that can post as that source can still approve a spec.

### D5 Spec PR reviews

The spec PR loop in `src/pass.ts` already reads each watched `spec/` PR and
the epic its paths belong to. When the specs destination sets `lenses`, it
classifies the PR as SL4.2 and SL4.3 say, compiling the PR head's specs
with the same reader `validate` uses. It reads the head with the git fetch
cache and stores the class in the PR's `specPulls` slot keyed by head, so
an unchanged head costs no read beyond the statuses and reviews the loop
already makes. Only the pass for the PR's one epic classifies it.

A revision gets one review entry per lens in the report's `reviews`, with
`task` set to `spec#NUMBER`, `spec` the epic's root name, `title` the PR
title, `acceptance` the PR's changed task lines and the `validate`
result, and `writer` the PR author's login with no session. Drivers and
external runners dispatch it like any lens entry, and `avoozl review
spec#NUMBER --lens ID --head SHA` records its verdict and accepts a failed
one. Before returning an entry, the pass carries an earlier `success` over
a clean base merge as BU10 does, so a base update under BU5.3 doesn't
void every verdict.

Landing reuses the code `sl-land` changes: the destination's merge path
with the PR head pinned, and the same requested-changes and round rules.
On a merge queue base the pass adds the PR as MQ3.2 of the merge-queue
spec says, and the gate posts `success` on its queued commit only while
the spec PR still lands on that head, as MQ4.2 does for a task row. The
round counter lives in the PR's `specPulls` slot beside its base updates,
and a `steer` comment on the PR resets the hold as it does for a task. An
unattended pass then needs no person for anything but a root epic, a
`(**MANUAL**)` task and the changes D4 keeps human.

## Tasks

- [ ] `sl-policy` Read `specReview` from the policy [SL1] (§D1)
  - A destination or task with `specReview: "lenses"` or `"human"` loads,
    and the default is `human`.
  - `specReview: "yes"` fails to load, and so does `lenses` on a
    destination or task with no lens.
  - `lenses` where a lens has no `checkSources` entry fails to load.
  - A task's value replaces its destination's in the resolved target.
  - An integration with `specReview` fails to load.
- [ ] `sl-land` Land an authoring PR on its lenses and checks [SL2] (§D2)
  - With `specReview: "lenses"`, `reviews: 0` and `landing: "auto"`,
    `advance --land '*'` merges an authoring PR whose checks and lenses
    pass, with no approval and no auto-merge, and it verifies with no
    `conflict` row.
  - A requested-changes review on its head from someone other than the
    author keeps the PR open.
  - With `specReview: "human"`, the SR2 tests pass unchanged.
  - Changing `specReview` to `human` holds an open PR on the next pass
    and keeps an earlier landing verified.
  - After a switch to `human`, a pass with no stored state still verifies
    the PR that landed under `lenses`.
  - While `specReview` is `lenses`, a task PR that changes the policy
    file or a lens brief waits for a human sign-off.
  - An authoring task under `lenses` still neither stacks nor joins a
    set.
- [ ] `sl-build` Let lenses approve specs (**PARALLEL**)
  - [ ] `sl-show` Record and announce specs approved without a person [SL3] (§D3)
    - The receipt of a PR landed under `lenses` records
      `specReview: "lenses"`, and its `done` row names the specs lenses
      approved.
    - The waiting row's action says the PR will approve its specs
      without a person.
    - A writing pass comments once on the landed PR with the specs,
      lenses and checks, and a second pass adds no comment.
    - A spec PR landed under SL4 gets the same comment, and its spec
      issue says lenses approved it.
    - `status` and `setup` each print one warning per destination or
      task with `lenses` on every run.
  - [ ] `sl-revise` Land spec revisions on lenses [SL4] (§D5)
    - With `specReview: "lenses"` on the specs destination, a spec PR that
      changes an approved epic's task gets one review entry per lens with
      `task` `spec#NUMBER`, and `advance --land '*'` merges it once its
      checks, `validate` and every lens pass on its head.
    - A spec PR that adds a root epic, adds a spec no changed task links,
      links an existing spec outside the epic, or changes specs of two
      epics gets no review entry and keeps waiting for a person.
    - A spec PR that deletes a `(**MANUAL**)` task, drops its marker or
      drops a task's wait on it gets no review entry and keeps waiting.
    - A spec PR that changes a landed task's acceptance, unticks a task or
      changes a lens brief gets no review entry and keeps waiting.
    - A lens approval on an earlier head doesn't land a later head unless
      the later head is a clean base merge of it, and a requested-changes
      review keeps the PR open.
    - A spec PR that fails its lenses `reviewRounds` times shows
      `review-cap` and gets no further entry until a `steer` comment or
      `avoozl review spec#NUMBER --verdict accept`.
    - An unchanged head adds no GitHub read for classification on a
      second pass.
  - [ ] `sl-docs` Document lens-approved specs [SL1, SL2, SL3, SL4] (§D4, §D5)
    - `docs/github-workflow.md` shows `specReview` with the example above,
      lists what stays human, says lenses are only as strong as who can
      post their statuses and shows an unattended policy with
      `specReview: "lenses"` that needs no person after the root epic.
    - `docs/task-format.md` says an authoring PR needs a person unless
      `specReview` is `lenses`.
    - The `avoozl-epic` skill tells the driver never to set `specReview`
      itself.
