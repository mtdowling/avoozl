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
the lens pass. A spec PR that adds a new root epic still waits for a
person.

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

### Requirement SL2: Land an authoring PR without a person

1. With `specReview: "lenses"`, an authoring PR MUST land under its
   destination's `checks`, `lenses`, `reviews` and `landing` alone, as an
   ordinary task PR does. SR2.1 and SR2.2 MUST NOT apply to it.
2. A person's requested changes on the PR head MUST still hold it until
   that person clears them.
3. With `specReview: "human"`, every SR2 requirement MUST hold unchanged.
4. A change to `specReview` MUST apply from the next pass. A PR that
   already landed MUST keep its verified landing.
5. `specReview` MUST NOT change how a root epic is approved, or which
   tasks a pass may stack or join into a set.

### Requirement SL3: Show specs approved without a person

1. The landing receipt of an authoring task that landed under
   `specReview: "lenses"` MUST record `specReview: "lenses"`.
2. Its `done` row MUST say that lenses approved the specs it names.
3. While such a PR waits, its row's next action MUST say that the PR will
   approve the specs it names without a person.
4. A writing pass MUST comment once on a PR it lands under
   `specReview: "lenses"`, naming the specs it approved and the lenses and
   checks that passed.
5. `avoozl status` and `avoozl setup` MUST warn once per destination or
   task that sets `specReview: "lenses"`.

### Requirement SL4: Land spec revisions on lenses

1. When the tracker's specs destination sets `specReview: "lenses"`, a
   pass MUST request one review from each of that destination's lenses
   for each open spec PR it watches that revises an approved epic, on the
   PR's current head.
2. A spec PR revises an approved epic when each spec it changes belongs
   to an approved epic and each spec it adds is linked from a task the
   same PR adds or changes in one. Any other spec PR MUST keep waiting for
   a person, as it does today.
3. Such a spec PR MUST land under the specs destination's `checks`,
   `lenses` and `landing` when `avoozl validate` reports no diagnostics on
   its head and each lens approved that head. A lens review MUST NOT count
   toward a later head.
4. A person's requested changes on the PR head MUST still hold it until
   that person clears them.
5. The merged revision MUST apply exactly as a person's merge does,
   including reopening each task whose text changed.
6. `reviewRounds` MUST cap a spec PR's failed lens rounds as it caps a
   task's. At the cap the pass MUST hold the PR with a `review-cap` row
   and request no more reviews until the driver steers or accepts.

## Design

### D1 Policy

`specReview` joins the repository keys and the `tasks.<id>` keys in
`src/policy.ts`. `target` resolves it like `landing`, so a task's value
replaces its destination's. The policy reader checks the resolved lens
list of each destination and task with `lenses`, so a policy that would
let a spec land with no reviewer fails to load. The `integrations` reader
keeps its own key list, which leaves `specReview` out.

### D2 Landing

`signed` in `src/pass.ts` already lets every task without `authors` land
on its policy. It also returns `true` when the target's `specReview` is
`lenses`. The `human-review` row and the `conflict` row for an unsigned
merge then never appear for that task, while the existing checks, lenses,
reviews and requested-changes rules still decide its landing. Stacks and
sets keep excluding authoring tasks, since each generated spec should land
in a PR of its own.

### D3 Receipts and notices

`receipt` in `src/integration.ts` adds `specReview: "lenses"` when the
task's PR landed that way. The `done` row reads `Verified merge. Lenses
approved SPECS.` The waiting row's action names the specs it will approve
without a person. The landing comment uses the same once-per-PR notice
other landing comments use. `status` and `setup` read the policy and add
one warning per destination or task with `lenses`.

### D4 What stays human

A spec PR that adds a root epic, or a spec no approved epic links, keeps
the team's branch rules and waits for a person. A root epic still starts
only from a merged spec. A `(**MANUAL**)` task still needs a person. A hold
window that keeps a passing PR open before it lands is out of scope.

### D5 Spec PR reviews

The spec PR loop in `src/pass.ts` already reads each watched `spec/` PR and
the epic its paths belong to. When the specs destination sets `lenses`, it
classifies the PR as SL4.2 says, compiling the PR head's specs with the
same reader `validate` uses. A revision gets one review entry per lens in
the report's `reviews`, with `task` set to `spec#NUMBER`, so drivers and
external runners dispatch it like any lens entry, and `avoozl review
spec#NUMBER --lens ID --head SHA` records its verdict. The entry's
`acceptance` lists the PR's changed task lines and the `validate` result.
Landing reuses the destination's merge path with the PR head pinned, and
the round counter lives in the PR's `specPulls` state slot beside its base
updates. An unattended pass then needs no person for anything but a root
epic and a `(**MANUAL**)` task.

## Tasks

- [ ] `sl-policy` Read `specReview` from the policy [SL1] (§D1)
  - A destination or task with `specReview: "lenses"` or `"human"` loads,
    and the default is `human`.
  - `specReview: "yes"` fails to load, and so does `lenses` on a
    destination or task with no lens.
  - A task's value replaces its destination's in the resolved target.
  - An integration with `specReview` fails to load.
- [ ] `sl-build` Land and show authoring PRs approved by lenses (**PARALLEL**)
  - [ ] `sl-land` Land an authoring PR on its lenses and checks [SL2] (§D2)
    - With `specReview: "lenses"`, `reviews: 0` and `landing: "auto"`,
      `advance --land '*'` merges an authoring PR whose checks and lenses
      pass, with no approval, and it verifies.
    - A person's requested changes on its head keep the PR open.
    - With `specReview: "human"`, the SR2 tests pass unchanged.
    - Changing `specReview` to `human` holds an open PR on the next pass
      and keeps an earlier landing verified.
    - An authoring task under `lenses` still neither stacks nor joins a
      set.
  - [ ] `sl-show` Record and announce specs approved without a person [SL3] (§D3)
    - The receipt of a PR landed under `lenses` records
      `specReview: "lenses"`, and its `done` row names the specs lenses
      approved.
    - The waiting row's action says the PR will approve its specs
      without a person.
    - A writing pass comments once on the landed PR with the specs,
      lenses and checks, and a second pass adds no comment.
    - `status` and `setup` each print one warning per destination or
      task with `lenses`.
  - [ ] `sl-revise` Land spec revisions on lenses [SL4] (§D5)
    - With `specReview: "lenses"` on the specs destination, a spec PR that
      changes an approved epic's task gets one review entry per lens with
      `task` `spec#NUMBER`, and `advance --land '*'` merges it once its
      checks, `validate` and every lens pass on its head.
    - A spec PR that adds a root epic, or a spec no changed task links,
      gets no review entry and keeps waiting for a person.
    - A lens approval on an earlier head doesn't land a later head, and a
      person's requested changes keep the PR open.
    - After the merge, a task whose text the PR changed reopens as it does
      after a person's merge.
    - A spec PR that fails its lenses `reviewRounds` times shows
      `review-cap` and gets no further entry until a `steer` or accept.
  - [ ] `sl-docs` Document lens-approved specs [SL1, SL2, SL3, SL4] (§D4, §D5)
    - `docs/github-workflow.md` shows `specReview` with the example above,
      lists what stays human and shows an unattended policy with
      `specReview: "lenses"` that needs no person after the root epic.
    - `docs/task-format.md` says an authoring PR needs a person unless
      `specReview` is `lenses`.
    - The `avoozl-epic` skill tells the driver never to set `specReview`
      itself.
