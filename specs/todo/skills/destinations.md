---
category: Skills
---

# Destinations

A spec may send its task PRs to another repository, its destination,
while its issues stay in the repository that holds the spec, the
tracker. A spec without the option works as today. An SDK rewrite needs
this when its specs and reports are private but its code is public, or
when one epic changes more than one repository.

```markdown
---
repo: example/widget-sdk
---
```

## Requirements

- R1. A spec SHALL be able to name a destination with a `repo:` front
  matter key. A spec without the key SHALL keep its PRs in the tracker.
- R2. Every issue of a spec with a destination SHALL name that
  destination, and the graph JSON SHALL carry it.
- R3. A session SHALL claim a destination task with a create-only branch
  in the destination, open its PR there, and close the tracker issue once
  that PR merges.
- R4. The destination's ruleset, CI and `lens/*` statuses SHALL gate a
  destination PR, as the tracker's gate a tracker PR.
- R5. A destination PR and its lens reviews SHALL quote no task text
  unless the spec's front matter has `share: true`.
- R6. A leaf that writes a spec SHALL always open its PR in the tracker.
- R7. The README SHALL describe destinations.

## Design

### The keys

`repo: OWNER/NAME` names the destination. Its PRs target the
destination's default branch. `share: true` lets the destination see
task text; any other value, or no key, keeps task text in the tracker.
`share` changes nothing without `repo`.

A spec's whole graph goes to one destination. An epic that changes two
repositories uses one spec per repository, ordered as any two specs
are.

### Issues and the graph

The graph JSON gets a top-level `"repo"` and `"share"`, after `prs`,
only when the spec has `repo`. Each issue body gets one line under
`Door:` and one marker after the `order:` marker:

```markdown
Repo: `example/widget-sdk`

<!-- repo: example/widget-sdk -->
```

### Claims and PRs

The claim is the branch `task/TRACKER-N` in the destination, where
`TRACKER` is the tracker's repository name and `N` the issue number. The
session creates it through the destination's API, as it creates a
`task/<n>` claim today, so a 422 means another session holds it. The
work loop already ignores `task/` refs that aren't `task/<digits>`, so
these never pass for the destination's own claims.

The PR opens in the destination from that branch. Its body has the
markers `<!-- task-issue: OWNER/TRACKER#N -->`,
`<!-- claimed-by: SESSION -->` and `<!-- minimal-agent -->`, and no
`Closes #` line. In Tidy, a session closes the tracker issue once a
destination PR whose `task-issue` marker names it has merged, with a
marked comment naming the PR.

The state query reads each destination named by an open issue's `repo`
marker: its open and merged PRs into the default branch, its
`task/TRACKER-` refs and its base's checks. The ready rule reads the
claim in the destination. A set takes in only issues with the same
destination, and a stack stays inside one destination.

Settings that shape the work, `STALE_HOURS`, `CHUNK_MAX`,
`SMALL_PR_LINES` and `SPEC_PR`, come from the tracker's AGENTS.md.
Commit, check and push rules and `LENS_CHECKS` come from the
destination's AGENTS.md. A session makes a clone of each destination
beside `CHECKOUT` when it has none.

### The gate

The repo-setup skill sets the destination up like any repository, with
its labels, workflows, ruleset and `## Avoozl settings`. Lenses run with `REPO` set to the destination and read
the task issue from the tracker.

### Sharing

Without `share: true`:

- The PR's title is `Task TRACKER#N`, and its body has the plan
  checklist with no acceptance text, then the markers.
- A lens review lists its pass and fail lines by number only, such as
  `2. fail`, and states each finding in terms of the code alone.

A person reading the destination sees code and findings, and follows
the `task-issue` marker to the tracker when they have access.

### Spec PRs

Specs live in the tracker. A leaf that writes a spec opens its PR in the
tracker, whatever its own spec's `repo` says.

## Tasks

- [ ] `dest-format` Read `repo` and `share` in spec-to-issues (R1) (R2)
  - Door: one-way: adds the `repo` and `share` front matter keys, the graph JSON's `repo` and `share` keys and the `repo` issue marker, which specs and sessions use.
  - `skill/spec-to-issues/SKILL.md` reads both keys, writes `"repo"` and `"share"` after `"prs"` only for a spec with `repo`, and writes the `Repo:` line and marker in each issue body.
  - A spec without `repo` makes the same graph JSON and issue bodies as before, byte for byte.
- [ ] `dest-uses` Use destinations in the loop, lenses and docs (**PARALLEL**)
  - [ ] `dest-loop` Claim, open and close destination tasks in the loop (R3) (R5) (R6)
    - Door: one-way: adds the `task/TRACKER-N` claim branch and the `OWNER/TRACKER#N` form of the `task-issue` marker, which every session reads.
    - `skill/work-loop/SKILL.md` claims a destination task with a create-only `task/TRACKER-N` branch through the destination's API, and opens the PR there with the design's markers and no `Closes #` line.
    - Its state query reads each destination's PRs, `task/TRACKER-` refs and base checks, and its ready rule reads the claim in the destination.
    - Its Tidy step closes a tracker issue once a destination PR whose marker names it has merged.
    - Its sets take in only issues with the same destination, and its stacks stay inside one destination.
    - Without `share: true`, its PR title and body follow the design's sharing rules.
    - A leaf that writes a spec opens its PR in the tracker.
  - [ ] `dest-lens` Review destination PRs in the lens-review skill (R4) (R5)
    - `skill/lens-review/SKILL.md` runs with `REPO` set to the destination, reads the task issue from the tracker by the `task-issue` marker, and posts its review and status in the destination.
    - Without `share: true`, its review lists pass and fail lines by number only.
  - [ ] `dest-docs` Describe destinations in the README (R7)
    - `README.md` has a section on destinations with the two front matter keys, the claim branch, where the gate runs, the sharing rules, and a note that repo-setup runs on each destination.
