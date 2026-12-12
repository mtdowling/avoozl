# Nesting

A ticked group passes its waits through, and a parallel group holds an
ordered one.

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

<!-- task-graph -->
```mermaid
graph TD
  a["a First"]
  old_1["old-1 Landed child"]
  old_2["old-2 Landed child two"]
  fan_x["fan-x Branch x"]
  chain_1["chain-1 Chain step one"]
  chain_2["chain-2 Chain step two"]
  z["z Last, from C:\out"]
  a --> old_1
  old_1 --> old_2
  old_2 --> fan_x
  old_2 --> chain_1
  chain_1 --> chain_2
  fan_x --> z
  chain_2 --> z
```
<!-- /task-graph -->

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
