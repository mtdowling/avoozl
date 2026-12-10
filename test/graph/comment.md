<!-- spec-to-issues graph -->
(from bot)

Issue graph for `test/graph/specs/todo/examples/cache.md`.

```mermaid
graph TD
  cache_design["cache-design Write the cache design"]
  cache_docs["cache-docs Document the cache"]
  cache_design --> cache_docs
```

<details><summary>Issue graph JSON</summary>

```json
{
  "spec": "cache", "path": "test/graph/specs/todo/examples/cache.md",
  "format": "list", "prs": "one",
  "blobs": {"test/graph/specs/todo/examples/cache.md": "646df7e924ae65ee6a371d914673a229f0ff222b"},
  "issues": [
    {"id": "cache-design", "title": "Write the cache design", "depends_on": [], "door": "two-way"},
    {"id": "cache-docs", "title": "Document the cache", "depends_on": ["cache-design"], "door": "two-way"}
  ]
}
```

</details>

<!-- minimal-agent -->
