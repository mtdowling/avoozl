# Avoozl

Avoozl turns a reviewed spec into GitHub issues that agent sessions work
through on their own. GitHub holds every piece of state, and a ruleset
blocks each merge until CI and fresh reviews pass. There is no Avoozl code:
three agent skills do the work.

```sh
gh issue list --repo mtdowling/avoozl --label minimal-test
```

1. **Specs become issues.** A spec PR carries a design doc or a Kiro spec.
   The [spec-to-issues](skill/spec-to-issues/SKILL.md) skill posts its
   issue graph on the PR, and after the merge creates one issue per task,
   with blocked-by links.
2. **Sessions run the work loop.** Any number of agent sessions run the
   [work-loop](skill/work-loop/SKILL.md) skill. Each turn reads live state,
   claims a ready issue with a create-only `task/<n>` branch, builds it,
   and turns on auto-merge.
3. **Lenses review in a fresh context.** The
   [lens-review](skill/lens-review/SKILL.md) skill runs each lens as a
   subagent that never saw the work. A lens posts a review and a
   `lens/<name>` status. The doors lens holds back public surface no spec
   named, by the rules in [skill/doors.md](skill/doors.md).
4. **The ruleset blocks merges.** The ruleset on `exp/minimal` requires CI
   on three systems and every `lens/*` status, so a new push needs fresh
   passes.

See [docs](docs/README.md) for the spec formats, the labels and markers,
and the ruleset.
