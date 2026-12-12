# Release notes page

The docs site gets a release notes page that lists each version's changes,
fed from the changelog.

## Tasks

- [ ] `notes` Ship the releases page (**PHASE**)
  - [ ] `changelog` Read the changelog
    - [ ] `changelog-parse` Parse the changelog
      - `parseChangelog` returns one entry per `## ` heading in
        `CHANGELOG.md`, with its version, date and change lines.
    - [ ] `changelog-test` Test the parser
      - A test covers a changelog with two versions and one with none.
  - [ ] `page` Build the releases page (**PARALLEL**)
    - [ ] `page-route` Add the releases page
      - `/releases` renders a page titled "Releases" that lists each
        entry from `parseChangelog`, newest first.
    - [ ] `page-feed` Add the releases feed
      - Door: one-way: feed readers subscribe to `/releases.xml`.
      - `/releases.xml` is an Atom feed with one item per entry.
  - [ ] `page-check` Read the page on a phone (**MANUAL**)
    - The page reads without sideways scrolling on a phone screen.
  - [ ] `archive-spec` Write the archive page spec
    - Writes spec: `specs/todo/docs/release-archive.md`
    - The spec has `## Requirements`, `## Design` and `## Tasks`.
- [ ] `archive-check` Check the landed archive page (**PHASE**)
  - Depends on spec: `release-archive`
  - Each version older than the newest ten has a link on
    `/releases/archive`.
