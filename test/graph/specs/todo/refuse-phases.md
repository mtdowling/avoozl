# Phase refusals

## Tasks

- [ ] `p0` A phase (**PHASE**)
  - [ ] `inner` A phase inside a phase (**PHASE**)
    - It works.
  - [ ] `write-kid` Write a child
    - Writes spec: `specs/todo/kids/kid.md`
    - It works.
  - [ ] `wait-kid` Wait on the child in the same phase
    - Depends on spec: `kid`
    - It works.
- [ ] `loose` A top-level item that is no phase
  - It works.
- [ ] `all` A slug that names the one phase (**PHASE**)
  - It works.
- [ ] `p9` A phase whose child already landed (**PHASE**)
  - [x] `write-done` Write a child that landed
    - Writes spec: `specs/todo/kids/done-kid.md`
    - It works.
  - [ ] `wait-done` Wait on the landed child in the same phase
    - Depends on spec: `done-kid`
    - It works.
- [x] `p10` A landed phase (**PHASE**)
  - [x] `p10-a` A landed task
    - It works.
  - [ ] `p10-b` A task a revision added under it
    - It works.
- [ ] `p/11` A phase slug with a slash (**PHASE**)
  - It works.
