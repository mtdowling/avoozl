// In flight shows a serial run as one row (serial-task-runs SR6.1): its
// members in order, how many are done, and the run's pull request. The
// browser part is skipped when no Chrome is found.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runLine } from '../src/in-flight-api.ts'
import { findChrome, type Harness, type Page } from './browser/chrome.ts'
import { withChrome } from './browser/harness-page.ts'
import { inFlight } from './browser/in-flight-nav.ts'

test('a run reads as its members and how many are done', () => {
  assert.equal(
    runLine({
      members: [
        { id: 'p-1', done: true },
        { id: 'p-2', done: true },
        { id: 'p-3', done: false },
      ],
      done: 2,
    }),
    'Run of 3: p-1, p-2, p-3 · 2 of 3 done',
  )
})

const chrome = findChrome()
const skip = chrome ? false : 'no Chrome found; set AVOOZL_CHROME to run the In flight run browser test'
let harness: Harness, page: Page
withChrome(chrome, (got) => ({ harness, page } = got))

test('a run is one In flight row with its member count and the pull request chip', { skip }, async () => {
  await page.open(harness.url({ page: 'app', run: '1' }), { width: 1280, height: 900 })
  await inFlight(page)
  await page.until(`document.querySelectorAll('[data-in-flight-row]').length === 1`, 30000)
  assert.equal(await page.evaluate(`document.querySelector('[data-in-flight-row] [data-in-flight-run]').textContent`), 'Run of 3: p-1, p-2, p-3 · 2 of 3 done')
  assert.equal(await page.evaluate(`document.querySelector('[data-in-flight-row] [data-pr-chip]').textContent`), 'PR #430')
  assert.deepEqual(page.errors, [])
})
