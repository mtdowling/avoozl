# Implementation Plan: Upload limit

## Tasks

- [ ] 1. Enforce the size limit
  - [ ] 1.1 Read `UPLOAD_MAX_BYTES` in `src/config.ts`
    - Default to 10 MB when it is unset.
    - _Requirements: 1.1_
  - [ ] 1.2 Stop reading an upload past the limit in `src/upload.ts`
    - Delete the partial file.
    - _Requirements: 1.2_

- [ ] 2. Answer 413 with the limit
  - _Requirements: 2.1_
