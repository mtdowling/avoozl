---
repo: avoozl
category: Planning
---

# Avoozl

Avoozl turns a spec a person approves into landed code. It reads spec
folders, builds a graph from each spec's task list, starts a coding agent on
each ready task in its own worktree, runs the repository's checks on the
exact commit the agent made, and lands the work by the repository's
`landing` setting. Agents run as Kiro Crew chats or as process harnesses
started by each `avoozl tick`. Avoozl is a local application with a Kiro Crew
app page, a CLI and an MCP server; a timer or the app's cron runs the tick,
and each tick can also keep the page up on its own.

Git and GitHub hold the state that matters: specs, approvals, ticks and what
landed. SQLite is a cache that `avoozl rebuild` makes again. GitHub is
optional: a Local only workspace needs only Git.

**Autopilot** is the page's name for the server loop: `loop` in this
machine's config, which lets each tick claim and start ready tasks. The
`delivery` key in `.avoozl.json`, the `delivery.*` operations, the CLI and
the `plans_*` MCP names keep the word delivery.

This file is an index. The product spec is split into the topic specs below.
Requirement, design section and fact numbers are product-wide: each number
lives in exactly one topic spec, so a bare `R87.4` or `§4.26` names one place.

## Requirements

| Spec | Requirements | Design sections |
| --- | --- | --- |
| [Avoozl app, page, CLI and MCP](avoozl-app.md) | 1, 20, 21, 26, 56, 60, 62, 73, 98 | 4.1, 4.2, 4.5, 4.6, 4.7, 7, 8, 8.7, 8.9 |
| [Workspaces and state](avoozl-workspace.md) | 2, 3, 19, 114, 118 | 1, 2, 3, 3.1, 3.3, 3.4, 4, 4.3, 4.42, 4.46 |
| [Specs, tasks and epics](avoozl-specs.md) | 4, 30, 59, 61, 111, 115, FS1, 117 | 4.16, 4.40, 4.43, FS1, 4.45, 6.8, 6.9 |
| [Readiness, verification and landing](avoozl-delivery.md) | 6, 7, 8, 9, 75, 77, 80, 86, 87, 112, 113 | 4.21, 4.23, 4.25, 4.26, 4.41, 5 |
| [Review gates](avoozl-review.md) | 36, 37, 38 | 5.2 |
| [GitHub policy, modes and incoming items](avoozl-github.md) | 10, 11, 12, 28, 50, 54, 110 | 4.4, 4.12, 4.13, 4.34, 4.39, 6, 6.1, 6.6 |
| [Working branches, spec issues and assignment](avoozl-branches.md) | 92, 102, 116 | 4.27, 4.32, 4.44 |
| [Executors, harnesses and roles](avoozl-harness.md) | 46, 53, 88, 93, 94, 95, 96, 97 | 4.10, 4.28 |
| [Plugins, security follow-ups and release](avoozl-plugins.md) | 24, 34, 83 | 4.8, 6.12, 13 |
| [Content rules](avoozl-content.md) | 40, 85 | 4.9, 6.14 |
| [Flow timing, stop the line and Activity](avoozl-flow.md) | 43, 44, 45, 64, 71, 106 | 4.11, 4.19, 4.35 |

### Scope

In scope:

- One Avoozl Kiro Crew app with a backend, page, skills, and MCP surface, and
  the same page served by Avoozl itself, kept up by each tick.
- Single-file specs and Kiro spec folders as plan layouts.
- Local planning and delivery with no GitHub dependency.
- GitHub spec issues, epic issues, labeled issues, pull requests and landing.
- Agents on any harness: Kiro Crew chats or process harnesses under the
  supervisor.
- A plugin seam for content rules, credentials, checks and context, loaded
  only with consent (Requirement 34). The public repository ships only
  test-only fake plugins; real integrations are separate packages.
- An open-source release.

Non-goals:

- A chat, terminal, file browser or memory system.
- A second writable task store beside git.
- Any private or company-internal integration in the public repository, by
  name or by implementation. Such integrations live in their own packages and
  plug in through the seam (Requirement 34.10).
- Reading or writing another Kiro Crew app's private data or routes.
- GitHub Apps, hosted services, or shared databases.

## Tasks

The tasks live in the topic specs.
