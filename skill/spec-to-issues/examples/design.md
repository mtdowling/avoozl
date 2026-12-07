# Release notes page

The docs site gets a release notes page that lists each version's changes,
fed from the changelog.

## Requirements

- R1. The site has a page at `/releases` that lists every version, newest
  first.
- R2. Each version shows its date and its changes from `CHANGELOG.md`.

## Tasks

### T1 Parse the changelog (R2)

Depends on: none

- `parseChangelog` returns one entry per `## ` heading in `CHANGELOG.md`,
  with its version, date and change lines.
- A test covers a changelog with two versions and one with none.

### T2 Add the empty releases page (R1)

Depends on: none

- `/releases` renders a page titled "Releases" with an empty list.

### T3 List the versions on the page (R1) (R2)

Depends on: T1, T2

- `/releases` lists each entry from `parseChangelog`, newest first, with
  its date and change lines.
