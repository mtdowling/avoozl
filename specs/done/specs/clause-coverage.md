---
repo: self
category: Specs
---

# Clause coverage

A spec can require every requirement criterion and design section it
defines to be cited by at least one of its tasks. `avoozl validate` then
reports a clause no task builds, so a plan can't drop a requirement
without anyone noticing.

```markdown
---
repo: sdk
category: SDK
coverage: required
---

# Union mapping

## Requirements

### Requirement UM1: Decode unknown variants

1. The decoder MUST keep an unknown variant's name.
2. The decoder MUST keep an unknown variant's value.

## Design

### D1 Unknown variant type

## Tasks

- [ ] `um-decoder` Decode unknown variants [UM1.1] (§D1)
  - The decoder keeps the variant name.
```

`avoozl validate union-mapping --json` reports `task.ref-uncovered` for
`UM1.2`, which no task cites, and exits 1. Without `coverage: required`,
the same report lists `UM1.2` under `uncovered` and adds no diagnostic.

## Requirements

Today `avoozl validate` checks that each ref a task cites exists, with
`task.ref-unknown` and `task.ref-file-missing`. Nothing checks the other
direction. A requirement criterion or design section that no task cites
passes validation, and a reviewer has to compare the lists by hand.

### Requirement CC1: Find uncovered clauses

1. A clause MUST be a requirement criterion such as `UM1.2`, a requirement
   with no numbered criteria such as `UM2`, a design section such as `§D1`
   or `§4.26`, or a fact row `F<n>`, defined in the spec's own requirements
   and design sources as the ref rules already read them.
2. A criterion MUST count as covered when a task in the same spec cites
   it, cites its requirement (`UM1` covers `UM1.1` and `UM1.2`), or cites
   a range that contains it (`UM1.1–UM1.3` covers `UM1.2`).
3. A design section MUST count as covered when a task cites it or one of
   its parent sections (`§4` covers `§4.26`). A fact row MUST count as
   covered only when a task cites it.
4. Every task leaf in the spec MUST count, including manual tasks. An
   inclusion line and a parallel or ordinary group MUST NOT count.
5. Clauses in a bugfix spec's `Unchanged behavior` section MUST count as
   covered, since they already apply to every leaf.
6. Each spec MUST be checked against its own files. A parent MUST NOT
   cover a child's clauses, and a child MUST NOT cover a parent's.

### Requirement CC2: Report coverage

1. `avoozl validate SPEC --json` MUST list, for each spec it reads, the
   uncovered clauses in `uncovered` as `{ "kind", "ref", "file", "line" }`,
   in file order, whether or not the spec requires coverage.
2. A spec whose front matter sets `coverage: required` MUST get one
   `task.ref-uncovered` diagnostic per uncovered clause, naming the clause,
   its file and line, and saying to cite it from a task or remove it.
3. Front matter MUST accept `coverage` with the single value `required`.
   Any other value MUST produce the existing front matter diagnostic.
4. A spec without `coverage: required` MUST validate exactly as it does
   today, so existing trackers see no new diagnostics.
5. `avoozl validate` text output MUST print the uncovered count for each
   spec that has any.

### Requirement CC3: Document coverage

1. `docs/task-format.md` MUST describe `coverage: required`, what counts
   as covered, and the `uncovered` list.
2. The driver skill's **Draft a spec** MUST tell the author to set
   `coverage: required` on a spec whose requirements are a contract, and
   to resolve every `task.ref-uncovered` before opening the spec PR.

## Design

### D1 Reuse the ref sources

`refSources` already reads each spec's requirement and design IDs with
their lines, and `resolveRefs` already expands each cited entry. Coverage
collects every ID from the sources, marks the IDs each leaf's resolved
refs reach, expands requirements to their criteria, ranges to their
members and design sections to their descendants, and returns the rest in
source order. It adds no new parsing of clause syntax.

### D2 Opt in per spec

A tracker's existing specs often leave some clauses uncited on purpose,
for example background requirements. Making coverage a diagnostic for
every spec would fail those trackers on upgrade. Front matter puts the
choice in the spec, where its reviewers see it, and the `uncovered` list
still shows the gap to a reviewer or a lens for any spec.

## Tasks

- [x] `cc-find` Compute uncovered clauses for each spec [CC1.1, CC1.2, CC1.3, CC1.4, CC1.5, CC1.6] (§D1)
  - A criterion cited by its requirement, its own ID or a containing range
    counts as covered.
  - A design section cited directly or through a parent section counts as
    covered, and a fact row counts only when cited.
  - Inclusions and groups cover nothing, and manual leaves do.
  - A parent's citations don't cover a child's clauses, and the reverse holds.
- [x] `cc-report` Report coverage from validate [CC2.1, CC2.2, CC2.3, CC2.4, CC2.5] (§D2)
  - `--json` lists `uncovered` for every spec, with kind, ref, file and line.
  - `coverage: required` adds one `task.ref-uncovered` diagnostic per
    uncovered clause and makes validate exit 1.
  - A spec without the key produces the same diagnostics as before, and an
    unknown `coverage` value is a front matter diagnostic.
- [x] `cc-docs` Document clause coverage [CC3.1, CC3.2]
  - `docs/task-format.md` shows a spec with `coverage: required` and the
    resulting diagnostic.
  - The driver skill's **Draft a spec** names the key and the diagnostic.
