# Spec link refusals

PRs: one

## Tasks

- [ ] `early` Wait on a child before its writer
  - Depends on spec: `child-a`
  - It works.
- [ ] `write-out` Write a spec outside specs/todo
  - Writes spec: `specs/done/out.md`
  - It works.
- [ ] `write-a` Write a child
  - Writes spec: `specs/todo/kids/child-a.md`
  - It works.
- [ ] `write-a-again` Write the same path
  - Writes spec: `specs/todo/kids/child-a.md`
  - It works.
- [ ] `write-name` Write a name another leaf writes
  - Writes spec: `specs/todo/other/child-a.md`
  - It works.
- [ ] `write-taken` Write a name a spec already has
  - Writes spec: `specs/todo/new/refuse-shape.md`
  - It works.
- [ ] `wait-unknown` Wait on no spec
  - Depends on spec: `nowhere`
  - It works.
- [ ] `bad-links` Write and wait with unquoted links
  - Depends on spec: nest
  - Depends on spec: `nest`, `nowhere`
  - Writes spec: specs/todo/kids/unquoted.md
  - It works.
- [ ] `write-up` Write a path that climbs out of specs/todo
  - Writes spec: `specs/todo/../done/up.md`
  - It works.
