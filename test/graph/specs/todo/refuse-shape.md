# Shape refusals

Each task below breaks one list rule.

## Tasks

- [ ] `one` A leaf with no acceptance
- [ ] `grp` A group with a bullet (**MANUAL**)
  - A bullet on a group.
  - [ ] `two` A child
    - Depends on: `one`
    - It works.
- [ ] No slug here
  - It works.
- [ ] `two` A duplicate
  - It works.
- [?] `three` A bad box
  - It works.
- [ ] `four` A leaf whose title wraps
  onto a second line (**PARALLEL**)
  - It works.

```markdown
- [ ] A fenced item is not an item
```

### A heading changes nothing

- [ ] `a-b` Node a-b
  - It works.
- [ ] `a_b` Node a_b
  - It works.
- [ ] `spec-x` A slug whose node a spec node takes
  - It works.
- [ ] `five` Write spec x
  - Writes spec: `specs/todo/x.md`
  - It works.
