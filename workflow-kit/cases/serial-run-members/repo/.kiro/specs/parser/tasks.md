---
repo: app
---

# Tasks: Parser

## Phase 1: Parser

- [ ] `p-1` Read the token table
  - Each row defines one token kind
- [ ] `p-2` Report unknown tokens
  - Each unknown token has a line and column
- [ ] `p-3` Name the token file in each report
  - Each report names its file
- [ ] `p-4` Write reports (**PARALLEL**)
  - [ ] `p-5` Write a text report
    - Each unknown token is on its own line
  - [ ] `p-6` Write a JSON report
    - Each unknown token is an object
