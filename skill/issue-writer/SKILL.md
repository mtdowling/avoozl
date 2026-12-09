---
name: issue-writer
description: Turn a one-line ask into one GitHub issue the work loop can
  run, with acceptance bullets, blockers, the task marker and existing
  labels. Checks the repository's visibility and strips private details
  from a public issue. For small goals with no spec; points bigger ones
  at a spec.
---

# Write one task issue

Turn a small ask, such as "the work loop names no sleep command for Codex", into
one issue a [work-loop](../work-loop/SKILL.md) session can claim and
finish in one PR.

```sh
gh repo view mtdowling/avoozl --json visibility,nameWithOwner
```

Inputs: `REPO`, `LABEL` (the work loop's label, such as `task`)
and the ask. `SCRIPTS` is the
[internal scripts](../rules.md#internal-scripts) folder. Follow
[rules.md](../rules.md), its [One-way doors](../rules.md#one-way-doors) section and its
[Tag every post](../rules.md#tag-every-post) rule.

## Steps

1. **Size it.** Read the files the ask touches. When the work belongs
   to a spec, such as a change to what an open spec task builds, make it
   a proposed spec edit as [rules.md](../rules.md#sort-a-follow-up-first)
   case 1 says, and create no issue. Text that a closed spec task wrote
   is ordinary repository content: a fix to it is a loose issue. When
   the fix meets the [no-issue bar](../rules.md#no-issue-fixes), open a
   no-issue fix PR, as rules.md and the work-loop skill's
   [no-issue-fixes.md](../work-loop/no-issue-fixes.md) say,
   create no issue, and reply with the PR's link. Anything bigger, any
   one-way door and anything a spec task covers never gets a fix PR: it
   gets an issue, or the spec edit or spec this step names. Write a spec
   instead, and stop with a one-line reply that says so,
   when the work:
   - needs more than one PR, or more tasks than one set holds
     ([`CHUNK_MAX`](../rules.md#settings)),
   - needs a design choice the ask doesn't settle, or
   - adds, changes or removes a public surface: a one-way door needs a
     person's approval in a spec.
2. **Look for a duplicate.** Search open issues for the same work:
   `gh issue list --repo REPO --state open --search 'WORDS in:title,body'`.
   When one exists, reply with its link and create nothing.
3. **Read the visibility.** `visibility` from the command above is
   `PUBLIC`, `PRIVATE` or `INTERNAL`. For a public repository, write the
   issue with no internal host or URL, no person's name or alias, no
   local path such as `/Users/...`, no secret or token, and no internal
   tool or project name. Say what the thing does instead. Read the draft
   again for each of these before you post.
4. **Pick the labels.** Read the repository's labels with
   `gh label list --repo REPO --limit 200`. Use `LABEL` and each existing
   label that fits, such as `bug`. Never create a label.
5. **Write the body** to a file, such as `/tmp/issue-SLUG.md`. `SLUG` is
   a short kebab-case name for the ask, unique among open issues.

```markdown
The work loop's Sleep section names the sleep command for Claude Code
only, so a Codex session has to guess.

Depends on: none

## Acceptance

- [ ] `skill/work-loop/SKILL.md` names the sleep command for Codex.

<!-- spec:none task:codex-sleep -->
<!-- minimal-agent -->
```

   After the tag, start with one to three sentences on the problem. Write
   `Depends on: #N, #M` when the work needs other open issues first, or
   `Depends on: none`. Each acceptance line is one check the review can run
   against the PR. The marker is the one spec-to-issues writes, with
   `spec:none` for an issue that no spec holds. Add a Mermaid diagram
   only when the ask has an order or flow of three or more steps that
   prose makes hard to follow.
6. **Create it**, with every label in the same call:

```sh
sh SCRIPTS/post REPO issue-create - /tmp/issue-SLUG.md --title 'Name the Codex sleep command' \
  --label LABEL --label bug
gh api repos/REPO/issues/NEW --jq .id
```

7. **Link the blockers.** For each `Depends on:` issue, read its REST `id` and
   add one link:

```sh
gh api -X POST repos/REPO/issues/NEW/dependencies/blocked_by -F issue_id=ID
```

8. Delete the body file and reply with the issue's link.
