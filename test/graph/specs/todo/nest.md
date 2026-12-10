# Nesting

A ticked group passes its waits through, and a parallel group holds an
ordered one.

PRs: split

~~~markdown
```
A backtick fence inside a tilde fence closes nothing.
~~~

````markdown
```markdown
## Tasks

- [ ] `fake` A task inside a fenced example
  - It works.
```
````

## Tasks

- [ ] `a` First
  - It works.
- [x] `old` Landed group
  - [ ] `old-1` Landed child
    - It works.
  - [ ] `old-2` Landed child two
    - It works.
- [ ] `fan` Fan out (**PARALLEL**)
  - [ ] `fan-x` Branch x
    - Door: one-way: other repositories read its output.
    - It works, and this line
      wraps.
  - [ ] `fan-chain` A chain
    - [ ] `chain-1` Chain step one
      - It works.
    - [ ] `chain-2` Chain step "two" (**MANUAL**)
      - It works.
- [ ] `z` Last, from `C:\out`
  - It works.
