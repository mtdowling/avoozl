# A ticked task passes its dependencies through

`cache-build` is ticked, so its work already landed and the graph leaves
it out. `cache-docs` waited on it, so it waits on what `cache-build`
waited on instead: `cache-design`. The spec names no phase, so it is one
phase, `all`, with two open tasks.

The task list in `specs/todo/examples/cache.md`:

```markdown
## Tasks

- [ ] `cache-design` Write the cache design
  - `docs/cache.md` names the eviction rule.
- [x] `cache-build` Build the cache
  - `src/cache.ts` evicts the oldest entry first.
- [ ] `cache-docs` Document the cache
  - The README's cache section links `docs/cache.md`.
```

The graph comment it gets:

````markdown
<!-- spec-to-issues graph -->
<!-- minimal-agent -->
Task graph for `specs/todo/examples/cache.md`.

```mermaid
graph TD
  cache_design["cache-design Write the cache design"]
  cache_docs["cache-docs Document the cache"]
  cache_design --> cache_docs
```

<details><summary>Task graph JSON</summary>

```json
{
  "spec": "cache",
  "path": "specs/todo/examples/cache.md",
  "format": "list",
  "blobs": {
    "specs/todo/examples/cache.md": "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567"
  },
  "phases": [
    {
      "id": "all",
      "title": "cache",
      "open": 2
    }
  ],
  "tasks": [
    {
      "id": "cache-design",
      "title": "Write the cache design",
      "phase": "all",
      "depends_on": [],
      "door": "two-way"
    },
    {
      "id": "cache-docs",
      "title": "Document the cache",
      "phase": "all",
      "depends_on": [
        "cache-design"
      ],
      "door": "two-way"
    }
  ]
}
```

</details>
````

The phase PR's checklist, from `graph --checklist all`, keeps the ticked
task:

```markdown
- [ ] `cache-design` Write the cache design
- [x] `cache-build` Build the cache
- [ ] `cache-docs` Document the cache
```
