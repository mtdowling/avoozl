---
category: Skills
---

# Lens addenda

A repository may add its own rules to a lens's brief. An SDK rewrite has
review rules no general brief can know, such as its target architecture
and its compatibility policy, and today the only way to add them is to
copy every rule into each task's acceptance.

```sh
git show origin/main:.github/lenses/code.md
```

## Requirements

- R1. A lens SHALL read the file `.github/lenses/<lens>.md` at the PR's
  `BASE`, for `design`, `code` and `doors`, and SHALL apply its rules
  after its own brief's.
- R2. A lens SHALL read the addendum only at `BASE`, never at the PR's
  head, so a PR can't change the rules that review it.
- R3. An addendum SHALL only add rules. Where it conflicts with the
  brief, the brief SHALL win.
- R4. A lens's review SHALL name each addendum it applied, with the
  `BASE` commit it read.
- R5. The README SHALL describe lens addenda.

## Design

### The file

`.github/lenses/design.md`, `.github/lenses/code.md` and
`.github/lenses/doors.md` are plain prompt files, written like a brief. A
missing file means no addendum. A file for any other name changes
nothing: an addendum never adds a lens.

```sh
git show "origin/BASE:.github/lenses/code.md" 2>/dev/null
```

An addendum may name files the lens should read, such as an architecture
document. The lens reads them at `BASE` too, with `git show`, never from
its worktree at the head.

```markdown
# Code lens addendum

- Read `docs/architecture.md`. Fail a change that calls the transport
  layer from a generated client.
- Fail a change that removes a public type without a deprecation first.
```

Run on a local spec file, the design lens has no PR. It reads the
addendum at `origin/<default branch>` and prints the `Addendum:` line as
a PR review would.

### The review

The lens-review skill gives the reviewer the brief, then the addendum,
then the PR's diff, its task issue and the spec. It applies each
addendum rule as a brief rule: a real finding fails the lens. When an
addendum rule would relax a brief rule, the lens follows the brief and
lists the conflict under **Minor**.

The review body says which addendum it applied, on one line after the
pass and fail lines:

```markdown
Addendum: `.github/lenses/code.md` at 0123456789abcdef0123456789abcdef01234567
```

A review with no addendum has no such line. A change to an addendum
reaches a PR only once it has merged into `BASE`, and the lenses that
already passed on a head stay passed until the next push.

## Tasks

- [x] `addenda-lens` Read and apply addenda in the lens-review skill (R1) (R2) (R3) (R4)
  - Door: one-way: adds the `.github/lenses/<lens>.md` file, which repositories write and every lens reads.
  - `skill/lens-review/SKILL.md` step 2 reads `.github/lenses/<lens>.md` at `BASE` with `git show`, and gives it to the reviewer after the brief.
  - It says the lens reads each file an addendum names at `BASE` too, never from its worktree at the head.
  - Its "Run on a local spec file" section reads the addendum at `origin/<default branch>` and prints the `Addendum:` line.
  - Its `## Lens briefs` section lists the addendum, then the PR's diff, its task issue and the spec, and says a file for any other lens name changes nothing.
  - Its review body step adds the `Addendum:` line with the path and the `BASE` commit, and omits it when there is no addendum.
  - It says the brief wins a conflict, and that the lens lists the conflict under **Minor**.
- [x] `addenda-docs` Describe lens addenda in the README (R5)
  - `README.md` has a section on lens addenda with the three paths, the `BASE` rule and one example addendum.
