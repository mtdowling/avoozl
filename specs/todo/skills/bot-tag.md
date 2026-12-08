---
category: Skills
---

# Bot tag

Sessions post on GitHub as whatever login `gh` is signed in as, often a
person's own. A reader can't tell a session's comment from that person's
own words. Every post a skill writes says on its first line that a bot
wrote it.

## Requirements

- R1. A `BOT_TAG` setting SHALL hold the tag text, with the default
  `(from bot)`. The value `off` SHALL turn the tag off.
- R2. Every comment, issue body, PR body, review body and stop comment a
  skill writes on GitHub SHALL start with the tag as its own first line.
  `skill/rules.md` SHALL state this once, and each skill that posts SHALL
  link to that rule instead of restating it.
- R3. Markers SHALL stay as they are, and every rule that finds a post by
  its marker SHALL still find it with the tag in front.
- R4. Commits and commit messages SHALL get no tag.
- R5. The README SHALL describe the tag and the setting.

## Design

### The tag

The tag is the `BOT_TAG` value, plain, as the post's first line,
followed by a blank line and the rest of the body:

```markdown
(from bot)

Released: another session holds part of the spec.
<!-- minimal-agent -->
```

With `BOT_TAG: off`, the post has no tag line and starts with its own
first line. The value is used as written, with no quote mark, bold or
other wrapping.

### Where it goes

- The rule lives in a new `Tag every post` section of
  `skill/rules.md`, right after `Post with gh subcommands`, which keeps
  its name and anchor. The settings table gains the `BOT_TAG` row.
- Text that says where a body starts, such as the review body's first
  line, says that it starts after the tag.
- The skills' examples leave the tag out. The rule says to add it to
  every post, examples included, so the examples don't restate it.
- Each skill that reads settings reads `BOT_TAG` with the others. Each
  skill that posts links to the rule.
- Text that says a post "starts with" a marker, such as the graph
  comment the review looks for, says "contains" instead, since the tag
  now comes first. Markers are matched by `contains`, so the tag doesn't
  change which post a session finds.
- A commit status's description is not a post and gets no tag. The
  `Minimal` workflow's comment is posted by `github-actions[bot]`, which
  GitHub already marks as a bot, and stays as it is.
- The settings section in `AGENTS.md`, in repo-setup's template and in
  the README lists `BOT_TAG` with its default.

## Tasks

- [ ] `bot-tag` Tag every post the skills write (R1, R2, R3, R4, R5)
  - Door: one-way: `BOT_TAG` is a new settings key that repositories write into their `AGENTS.md`.
  - `skill/rules.md`'s settings table has a `BOT_TAG` row with default `(from bot)` and the value `off`.
  - `skill/rules.md` has one rule that every comment, issue body, PR body, review body and stop comment starts with the `BOT_TAG` value as its own plain first line, with one example.
  - Every skill that posts on GitHub links to that rule, and no skill restates the tag form.
  - No skill text says a post starts with a marker.
  - The settings sections in `AGENTS.md`, `skill/repo-setup/SKILL.md` and `README.md` list `BOT_TAG`.
  - `README.md` describes the tag and says commits get none.
