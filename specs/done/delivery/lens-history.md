---
repo: self
category: Delivery
---

# Lens history

Each lens review request carries that lens's earlier verdicts on the same
task PR. A reviewer of a repaired head can read what the last round
found and check the change since the head it reviewed, while still
reviewing the whole head.

```json
{
  "id": "union-generator/correctness/2b7e0c4d9a1f3e5b6c7d8e9f0a1b2c3d4e5f6a7b/5f0c1a9e2d3b",
  "task": "union-generator",
  "lens": "correctness",
  "head": "2b7e0c4d9a1f3e5b6c7d8e9f0a1b2c3d4e5f6a7b",
  "previous": [
    {
      "head": "9c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d",
      "state": "failure",
      "reviewUrl": "https://github.com/example/widget-sdk/pull/18#pullrequestreview-301",
      "at": "2026-12-03T17:40:00Z"
    }
  ]
}
```

The other entry fields are unchanged. Here the correctness lens failed
head `9c1d2e3` and the writer pushed `2b7e0c4`. The new reviewer reads
review 301 and the diff from `9c1d2e3` to `2b7e0c4`, then reviews the
whole head.

## Requirements

Today a lens review request names only the current head. A new head has
no lens statuses, so every lens runs again, but the reviewer starts with
no record of what that lens found before. A finding the new reviewer
doesn't rediscover can drop without anyone deciding it was fixed.

### Requirement LH1: Carry earlier verdicts

1. Each `reviews` entry from `avoozl advance --json` MUST include
   `previous`, the same lens's verdicts on earlier heads of the same task
   PR, newest first.
2. Each item MUST give the earlier `head`, its lens status `state`
   (`success` or `failure`), the `reviewUrl` the status links to, and the
   status time `at`. A `pending` status MUST NOT be listed.
3. `previous` MUST list at most five items and MUST be empty for a PR's
   first lens review.
4. `previous` MUST come only from the lens statuses on the PR's commits
   and the reviews they link, so GitHub stays the record. A head that is
   no longer in the PR, for example after a force push, MAY be omitted.
5. `previous` MUST NOT change the entry `id`, so a request already sent
   for a head isn't sent again.
6. An external runner MUST receive `previous` in the `review` operation.
7. `avoozl advance` text output MUST list each earlier verdict with its
   head and review link under the entry.
8. An item in `previous` MUST hold only the four fields in LH1.2. It MUST
   NOT carry a writer login, session ID, run ID, transcript, worker
   message or review text.
9. Reading the history MUST NOT write to GitHub: no comment, review,
   status, label, issue or PR body change. It MUST NOT be stored in
   Avoozl's state or cache.

### Requirement LH2: Use the history as context

1. The driver skill's **Review one lens** MUST tell the reviewer to read
   the reviews in `previous`, read the diff from the newest earlier head
   to `head`, and report any earlier finding that is still present as a
   current finding with evidence.
2. The skill MUST say that the history is context. The reviewer MUST
   still review the whole head against the brief and every acceptance
   line, and MUST NOT approve a head only because the earlier findings
   look fixed.
3. `docs/github-workflow.md` **Review with lenses** MUST describe
   `previous`.
4. When `previous` isn't empty, the skill MUST have the reviewer fail the
   head only on an earlier finding still present, a real finding in code
   changed since the newest earlier head, or an acceptance line still
   unmet. Other new findings MUST go under **Minor** and MUST NOT fail the
   head.

## Design

### D1 Read history from GitHub

A lens result is already a commit status whose `target_url` links the
comment review. The pass lists the PR's commits, reads each earlier
commit's status for `avoozl/lens/<id>`, newest commit first, and stops
after five verdicts. It stores nothing, so a pass on another machine
returns the same history, and a lost cache loses nothing.

### D2 Context, not a ledger

Avoozl doesn't track findings, closures or their states. The merged PR,
its checks and its reviews stay the only record. The history only saves
the reviewer from rediscovering the last round, and the verdict on the
current head is still the reviewer's own.

## Tasks

- [x] `lh-entry` Add earlier verdicts to lens review entries [LH1.1, LH1.2, LH1.3, LH1.4, LH1.5, LH1.8, LH1.9] (§D1)
  - A repaired head's entry lists the earlier failing verdict with its head,
    state, review link and time.
  - A first review has an empty `previous`, and pending statuses never appear.
  - At most five verdicts appear, newest first, and the entry ID is unchanged.
  - An item has exactly `head`, `state`, `reviewUrl` and `at`, and a pass
    that builds the history makes no GitHub write and stores nothing.
- [x] `lh-runner` Send earlier verdicts to runners and text output [LH1.6, LH1.7]
  - An external runner's `review` operation includes `previous`.
  - `avoozl advance` text output lists each earlier verdict under its entry.
- [x] `lh-skill` Document how reviewers use the history [LH2.1, LH2.2, LH2.3] (§D2)
  - **Review one lens** has the reviewer read the earlier reviews and the
    diff since the newest earlier head, and still review the whole head.
  - `docs/github-workflow.md` describes `previous` and says the history is
    context only.
- [x] `lh-scope` Narrow what fails a repaired head [LH2.4]
  - **Review one lens** fails a repaired head only on an earlier finding
    still present, a finding in code changed since the newest earlier
    head, or an unmet acceptance line, and lists other findings as minor.
