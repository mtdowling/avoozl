<!-- spec-to-issues graph -->
(from bot)

Task graph for `test/graph/specs/todo/examples/cache.md`.

```mermaid
graph TD
  cache_design["cache-design Write the cache design"]
  cache_docs["cache-docs Document the cache"]
  cache_design --> cache_docs
```

<details><summary>Task graph JSON</summary>

```json
{
  "spec": "cache", "path": "test/graph/specs/todo/examples/cache.md",
  "format": "list",
  "blobs": {"test/graph/specs/todo/examples/cache.md": "646df7e924ae65ee6a371d914673a229f0ff222b"},
  "phases": [{"id": "all", "title": "cache", "open": 2}],
  "tasks": [
    {"id": "cache-design", "title": "Write the cache design", "phase": "all", "depends_on": [], "door": "two-way"},
    {"id": "cache-docs", "title": "Document the cache", "phase": "all", "depends_on": ["cache-design"], "door": "two-way"}
  ]
}
```

</details>

<!-- minimal-agent -->
