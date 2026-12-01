---
repo: avoozl
category: GitHub
---

# Filtered issue reads

## Requirements

### Introduction

Each tick reads a repository's labeled issues (Workflow v1 rule 11) by asking
GitHub only for open issues that are assigned to the runner's login and carry
every execution label. The read costs one page per 100 such issues, however
long the repository's history, and it finds every issue the full list of
issues would.

### Requirement IR1: Candidate list

1. `readIssues` in `src/app/specs/labeled-issues.ts` SHALL list a repository's issues with `state=open`, `assignee=<login>`, `labels=<execute labels>`, `sort=created` and `direction=asc`.
2. An execution label whose name holds a comma SHALL stay out of the `labels` query and SHALL still be required on Avoozl's side.
3. A repository whose login `personOf` cannot name SHALL make no list read, and IR2 SHALL still run for it.
4. Every check `authorization` makes today SHALL still run on each listed issue: open, sole assignee, every execution label added by a writer, no exclude label, no spec mark, not a pull request, and no rename or edit after the label.

### Requirement IR2: Tasks missing from the list

1. A labeled-issue task whose issue is not in the list SHALL get one `issue()` read, unless the task is complete and has a `task_deliveries` row.
2. A closed issue SHALL make its task done, unless the task is already complete.
3. An open issue SHALL remove its task, unless its work started.
4. A 404 or 410 reply, or an issue whose `repository_url` names another repository, SHALL count as gone, and the task SHALL be removed unless its work started.
5. Any other failed read SHALL leave every task of that repository unchanged and SHALL be returned as a read error.

### Requirement IR3: Proof

1. Tests SHALL cover IR1 and IR2 with a fake GitHub that applies the list filters.
2. A tick against a repository with more than one page of issues SHALL make one list request for labeled issues.

## Design

### D1. List query

The tick lists issues like this:

```text
GET /repos/owner/repo/issues?state=open&assignee=runner&labels=avoozl:fix&sort=created&direction=asc&per_page=100
```

GitHub returns only issues that carry every label in `labels`, and matches
label names without regard to case, as `issuePasses` does. `assignee` matches
any of an issue's assignees, also without regard to case. The list holds
every issue that can qualify, and may hold more: an issue with a second
assignee, an exclude label, or a pull request. The checks in IR1.4 drop those
exactly as they do today.

`listIssues` in `src/app/github/github.ts` takes `labels: string[]` and
`assignee` in place of its single `label` option, which no caller passes.
`sort=created&direction=asc` keeps the order in which new tasks are added.

The query is a complete read of every issue that can qualify. The rule that
only a repository read whole changes its tasks holds with no cursor, no
stored state and no periodic full read. A label filter or login change takes
effect on the next tick.

### D2. Missing tasks

A full list of issues showed which tasks' issues had closed. The filtered list
holds open issues only, so a task missing from it gets one `issue()` read,
which is a conditional GET:

| Reply | Today, from the full list | Filtered |
| --- | --- | --- |
| Closed | Task done | Task done |
| Open, not qualifying | Task removed unless started | Task removed unless started |
| Deleted or transferred | Missing, task removed unless started | 404, 410 or another `repository_url`, task removed unless started |

GitHub replies to a read of a transferred issue with a redirect that `fetch`
follows, so the reply is the issue in its new repository. Checking `repository_url` keeps
a closed issue elsewhere from marking the task done.

A task that is complete and started skips the read. Neither outcome can
change it: a closed issue leaves a complete task as it is, and an open one
leaves a started task. Only `labeled-pulls.ts` removes `task_deliveries`
rows, and only for labeled pull request tasks, so every labeled-issue task
that landed keeps its row and is skipped. Complete tasks stay in the cache
until `avoozl rebuild`, so without the skip the reads would grow by one per
landed fix. The tasks still read are the few in flight and those whose issue
a person closed before work started.

### D3. Cost

A repository with about 1,100 issues and pull requests takes 12 list pages,
about 5 MB, per tick with the full list, fetched in order in about 9 seconds.
The filtered list is one page. `paginate` refuses a list over `MAX_PAGES`
pages (2,000 items) with a 413, which the full list reaches as a repository
grows; the filtered list stays far below it.

## Tasks

Tests use isolated temporary workspaces and a fake GitHub API. Task IDs start
with `fir-`.

- [ ] `fir-1` Filter the labeled issue list [IR1, IR3] (§D1, §D3)
  - `listIssues` sends `labels` and `assignee` beside its `sort` and `direction`, and the fakes in `src/app/test/fake-github.ts`, `src/app/test/workflow-kit-github.ts`, `src/app/specs/test/labeled-issues.test.ts` and `src/app/workers/test/claims.test.ts` apply them
  - Tests cover a second assignee, an exclude label, a comma in a label name and a missing login
  - A test with two pages of issues counts one list request
- [ ] `fir-2` Read tasks missing from the list [IR2] (§D2)
  - Tests cover a closed issue, an open issue that no longer qualifies, 404, 410, a transferred issue, a failed read, and a complete started task that makes no read
