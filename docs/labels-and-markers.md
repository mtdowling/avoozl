# Labels and markers

Avoozl keeps its state in GitHub. Labels say what a session may do with an
issue, and HTML comment markers tie issues, PRs and reviews together.

## Labels

| Label | Meaning |
|---|---|
| `minimal-test` | A task issue the work loop may take. |
| `spec:<name>` | The spec the issue comes from. |
| `one-way-door` | The task changes a public surface. |
| `hold` | Sessions push nothing for the issue until a person removes it. |
| `needs-human` | A person must decide before work goes on. |
| `stale` | Its claim had no push for `STALE_HOURS`, so another session may take it over. |

## Markers

| Marker | Where | Meaning |
|---|---|---|
| `<!-- spec:PATH task:ID -->` | issue body | the task the issue holds |
| `<!-- order:N -->` | issue body | its place in the spec's file order |
| `<!-- task-issue: N -->` | PR body | the issue the PR works |
| `<!-- claimed-by: SESSION -->` | PR body | the session holding the claim |
| `<!-- lens:NAME head:SHA verdict:V -->` | review | a lens result |
| `<!-- spec-to-issues graph -->` | spec PR comment | the reviewed issue graph |
| `<!-- minimal-agent -->` | any | written by a session or a lens |

A comment on a task issue without `<!-- minimal-agent -->` is a person
steering the task. The [work-loop](../skill/work-loop/SKILL.md) skill
follows it and replies.
