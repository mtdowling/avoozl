<!-- task-graph -->
```mermaid
graph TD
  cache_design["cache-design Write the cache design"]
  cache_build["cache-build Build the cache"]
  cache_docs["cache-docs Document the cache"]
  cache_design --> cache_build
  cache_build --> cache_docs
```
<!-- /task-graph -->

## Tasks

- [ ] `cache-design` Write the cache design
  - `docs/cache.md` names the eviction rule.
- [x] `cache-build` Build the cache
  - `src/cache.ts` evicts the oldest entry first.
- [ ] `cache-docs` Document the cache
  - The README's cache section links `docs/cache.md`.
