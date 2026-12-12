# Release notes page

The docs site gets a release notes page that lists each version's changes,
fed from the changelog.

<!-- task-graph -->
```mermaid
graph TD
  subgraph phase_notes["notes Ship the releases page"]
    changelog_parse["changelog-parse Parse the changelog"]
    changelog_test["changelog-test Test the parser"]
    page_route["page-route Add the releases page"]
    page_feed["page-feed Add the releases feed"]
    page_check["page-check Read the page on a phone"]
    archive_spec["archive-spec Write the archive page spec"]
  end
  subgraph phase_archive_check["archive-check Check the landed archive page"]
    archive_check["archive-check Check the landed archive page"]
  end
  spec_release_archive[["spec release-archive"]]
  changelog_parse --> changelog_test
  changelog_test --> page_route
  changelog_test --> page_feed
  page_route --> page_check
  page_feed --> page_check
  page_check --> archive_spec
  archive_spec --> archive_check
  archive_spec --> spec_release_archive
  spec_release_archive --> archive_check
```
<!-- /task-graph -->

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
